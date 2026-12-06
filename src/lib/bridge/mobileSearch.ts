/**
 * TypeScript port of the Rust vault search engine
 * (src-rust/src/commands/search_index.rs) for the Capacitor/Android bridge,
 * where the NAPI module isn't available. Same two-phase design and scoring so
 * mobile search results rank identically to desktop:
 *
 *   Phase 1 — fuzzy filename match against an in-memory file index
 *             (no file reads, instant), score ×3
 *   Phase 2 — substring content scan of up to 200 files, skipping files
 *             already matched by name
 *
 * The index caches file metadata with a 300s staleness TTL and rebuilds on
 * vault change. File I/O is injected so the engine is unit-testable without
 * Capacitor.
 */

export interface SearchMatch {
  path: string;
  line_number: number;
  line_text: string;
  match_start: number;
  match_end: number;
}

export interface SearchFileMeta {
  relative: string;
  fullPath: string;
  size: number;
}

export interface SearchFs {
  /** Walk the vault and return metadata for candidate text files. */
  listFiles(vault: string): Promise<SearchFileMeta[]>;
  /** Read a file's UTF-8 content by full path. */
  readFile(fullPath: string): Promise<string>;
}

export const SEARCH_TEXT_EXTS = new Set([
  "md", "txt", "markdown", "mdown", "mkdn", "mdwn", "org", "rst",
  "adoc", "asciidoc", "tex", "wiki", "mediawiki", "textile",
  "html", "htm", "xml", "json", "yaml", "yml", "toml", "ini", "cfg",
  "csv", "tsv", "log", "sh", "bash", "zsh", "fish", "py", "rb", "rs",
  "js", "ts", "jsx", "tsx", "css", "scss", "less", "go", "c", "cpp",
  "h", "hpp", "java", "kt", "swift", "r", "lua", "pl", "pm",
  "sql", "graphql", "proto",
]);

export const SEARCH_SKIP_DIRS = new Set([
  "node_modules", "target", "dist", "build", ".git", "__pycache__",
  ".cargo", ".rustup", "vendor", "venv", ".venv", ".tox",
  ".grimoire", ".obsidian", ".trash",
]);

export const MAX_FILE_SIZE_FOR_SEARCH = 1_048_576; // 1 MiB, matches Rust

const WORD_BOUNDARY = new Set([" ", "/", "_", "-", ".", ":"]);

/**
 * Faithful port of Rust fuzzy_score: sequential char match with bonuses —
 * +10 per matched char, +15 consecutive, +20 at a word boundary, +25 when
 * the match starts at position 0. Returns null when the needle doesn't
 * match in order.
 */
export function fuzzyScore(needle: string, haystack: string): number | null {
  if (needle.length === 0) return 0;
  const n = needle.toLowerCase();
  const h = haystack.toLowerCase();
  if (n.length > h.length) return null;

  let score = 0;
  let ni = 0;
  let firstPos = 0;
  let prevMatched = false;

  for (let hi = 0; hi < h.length; hi++) {
    if (h[hi] === n[ni]) {
      if (ni === 0) firstPos = hi;
      score += 10;
      if (prevMatched) score += 15;
      if (hi === 0 || WORD_BOUNDARY.has(h[hi - 1])) score += 20;
      prevMatched = true;
      ni++;
      if (ni === n.length) {
        if (firstPos === 0) score += 25;
        return score;
      }
    } else {
      prevMatched = false;
    }
  }
  return null;
}

const STALE_MS = 300_000;

export class MobileSearchIndex {
  private fs: SearchFs;
  private vaultPath = "";
  private files: SearchFileMeta[] = [];
  private builtAt = 0;
  private building: Promise<void> | null = null;

  constructor(fs: SearchFs) {
    this.fs = fs;
  }

  private async ensure(vault: string): Promise<void> {
    const stale = Date.now() - this.builtAt > STALE_MS;
    if (this.vaultPath === vault && this.files.length > 0 && !stale) return;
    if (!this.building) {
      this.building = (async () => {
        try {
          this.files = await this.fs.listFiles(vault);
          this.vaultPath = vault;
          this.builtAt = Date.now();
        } finally {
          this.building = null;
        }
      })();
    }
    await this.building;
  }

  /** Force a rebuild on next search (e.g. after external sync). */
  invalidate(): void {
    this.builtAt = 0;
  }

  /**
   * Two-phase search, same ranking as the Rust engine: filename scores first,
   * then the content of EVERY file (no 200-file cap — P1-2) until maxResults.
   * A filename-only entry is added only for files without a content match.
   * With `regex`, lines are matched with that pattern instead of `query` (P1-3).
   */
  async search(
    vault: string,
    query: string,
    caseSensitive: boolean,
    maxResults: number,
    regex?: RegExp,
  ): Promise<SearchMatch[]> {
    if (!query) return [];
    await this.ensure(vault);

    const results: Array<{ score: number; match: SearchMatch }> = [];
    const nameScores = new Map<string, number>();

    // Phase 1: fuzzy filename scores — no file reads (literal queries only)
    if (!regex) {
      for (const entry of this.files) {
        const score = fuzzyScore(query, entry.relative);
        if (score !== null) nameScores.set(entry.relative, score * 3);
      }
    }

    // Phase 2: content of every file (batched parallel reads for large vaults)
    const q = caseSensitive ? query : query.toLowerCase();
    const contentHit = new Set<string>();
    const BATCH_SIZE = 16;
    const candidates = this.files.filter((e) => e.size <= MAX_FILE_SIZE_FOR_SEARCH);
    outer: for (let b = 0; b < candidates.length; b += BATCH_SIZE) {
      if (results.length >= maxResults) break;
      const slice = candidates.slice(b, b + BATCH_SIZE);
      const contents = await Promise.all(
        slice.map((entry) => this.fs.readFile(entry.fullPath).catch(() => null)),
      );
      for (let idx = 0; idx < slice.length; idx++) {
        if (results.length >= maxResults) break outer;
        const content = contents[idx];
        if (content === null) continue;
        const entry = slice[idx];
        if (!regex && !(caseSensitive ? content : content.toLowerCase()).includes(q)) continue;

        const lines = content.split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (results.length >= maxResults) break outer;
          const line = lines[i].replace(/\r$/, "");
          let start = -1;
          let end = -1;
          if (regex) {
            regex.lastIndex = 0;
            const m = regex.exec(line);
            if (m && m[0].length > 0) { start = m.index; end = m.index + m[0].length; }
          } else {
            const pos = (caseSensitive ? line : line.toLowerCase()).indexOf(q);
            if (pos !== -1) { start = pos; end = pos + query.length; }
          }
          if (start === -1) continue;
          const first = !contentHit.has(entry.relative);
          contentHit.add(entry.relative);
          results.push({
            score: 10 + (first ? nameScores.get(entry.relative) ?? 0 : 0),
            match: { path: entry.relative, line_number: i + 1, line_text: line, match_start: start, match_end: end },
          });
        }
      }
    }

    // Filename-only entries for name matches without a content match
    for (const [relative, score] of nameScores) {
      if (contentHit.has(relative)) continue;
      results.push({
        score,
        match: { path: relative, line_number: 1, line_text: relative, match_start: 0, match_end: 0 },
      });
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, maxResults).map((r) => r.match);
  }
}
