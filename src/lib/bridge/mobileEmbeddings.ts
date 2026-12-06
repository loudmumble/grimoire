/**
 * Mobile embedding index — real implementations of index_vault,
 * get_index_stats, and semantic_search for the Capacitor bridge, replacing
 * the previous stubs so Smart Connections has true parity with desktop.
 *
 * Mirrors electron/ipc/ai.ts: embeddings fetched from Ollama's /api/embed
 * (LAN-reachable on Android once the network security config allows RFC1918
 * cleartext), content-hash-based incremental reindexing, cosine similarity
 * ranking. Vectors persist to `.grimoire/embeddings.json` in the vault via
 * the Capacitor Filesystem instead of SQLite.
 */
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";

const INDEX_FILE = ".grimoire/embeddings.json";
const MAX_EMBED_CHARS = 8000;
const SKIP_DIRS = new Set([
  "node_modules", "target", "dist", "build", "__pycache__",
  ".cargo", ".rustup", "vendor", "venv", ".venv", ".tox",
]);

interface EmbeddingEntry {
  hash: string;
  vector: number[];
}

interface EmbeddingIndexFile {
  model: string;
  entries: Record<string, EmbeddingEntry>;
}

function joinPath(...parts: string[]): string {
  return parts.filter(Boolean).join("/").replace(/\/+/g, "/");
}

async function contentHash(content: string): Promise<string> {
  const data = new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function fetchEmbedding(ollamaUrl: string, model: string, text: string): Promise<number[]> {
  const truncated = text.length > MAX_EMBED_CHARS ? text.slice(0, MAX_EMBED_CHARS) : text;
  const resp = await fetch(`${ollamaUrl}/api/embed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, input: truncated }),
  });
  if (!resp.ok) throw new Error(`Ollama embedding failed: ${resp.status}`);
  const data = (await resp.json()) as { embeddings?: number[][] };
  return data.embeddings?.[0] ?? [];
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0, normA = 0, normB = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB) || 1);
}

const VAULT_DIR = Directory.ExternalStorage;

interface CollectNotesResult {
  notes: { path: string; fullPath: string }[];
  scannedDirs: Set<string>;
  failedDirs: Set<string>;
  rootFailed: boolean;
}

function parentRelDir(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx === -1 ? "" : relPath.slice(0, idx);
}

function isNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: string } | null)?.code;
  return code === "ENOENT" || /not exist|no such file|not found|ENOENT/i.test(msg);
}

function isAbsenceConfirmed(relPath: string, scan: CollectNotesResult): boolean {
  if (scan.rootFailed) return false;
  const parent = parentRelDir(relPath);
  if (!scan.scannedDirs.has(parent) || scan.failedDirs.has(parent)) return false;
  if (parent) {
    const parts = parent.split("/");
    let cur = "";
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (scan.failedDirs.has(cur) || !scan.scannedDirs.has(cur)) return false;
    }
  }
  return true;
}

async function collectNotes(vault: string): Promise<CollectNotesResult> {
  const notes: { path: string; fullPath: string }[] = [];
  const scannedDirs = new Set<string>();
  const failedDirs = new Set<string>();
  let rootFailed = false;
  const prefix = vault.replace(/\/+$/, "") + "/";

  async function walk(dir: string, relDir: string, depth: number) {
    if (depth > 8) return;
    try {
      const result = await Filesystem.readdir({ path: dir, directory: VAULT_DIR });
      scannedDirs.add(relDir);
      for (const file of result.files) {
        if (file.name.startsWith(".")) continue;
        const fullPath = joinPath(dir, file.name);
        if (file.type === "directory") {
          if (SKIP_DIRS.has(file.name.toLowerCase())) continue;
          const childRel = relDir ? `${relDir}/${file.name}` : file.name;
          await walk(fullPath, childRel, depth + 1);
        } else if (file.name.endsWith(".md")) {
          const relative = fullPath.startsWith(prefix) ? fullPath.slice(prefix.length) : fullPath;
          if (relative.startsWith("consolidated/") || relative.includes("/consolidated/")) continue;
          notes.push({ path: relative, fullPath });
        }
      }
    } catch {
      failedDirs.add(relDir);
      if (relDir === "") rootFailed = true;
    }
  }
  await walk(vault, "", 0);
  return { notes, scannedDirs, failedDirs, rootFailed };
}

async function readNoteContent(fullPath: string): Promise<string> {
  const result = await Filesystem.readFile({
    path: fullPath,
    directory: VAULT_DIR,
    encoding: Encoding.UTF8,
  });
  return result.data as string;
}

async function loadIndex(vault: string): Promise<EmbeddingIndexFile> {
  try {
    const result = await Filesystem.readFile({
      path: joinPath(vault, INDEX_FILE),
      directory: VAULT_DIR,
      encoding: Encoding.UTF8,
    });
    const parsed = JSON.parse(result.data as string) as EmbeddingIndexFile;
    if (parsed && typeof parsed === "object" && parsed.entries) return parsed;
  } catch { /* missing or corrupt — start fresh */ }
  return { model: "", entries: {} };
}

async function saveIndex(vault: string, index: EmbeddingIndexFile): Promise<void> {
  await Filesystem.writeFile({
    path: joinPath(vault, INDEX_FILE),
    data: JSON.stringify(index),
    directory: VAULT_DIR,
    encoding: Encoding.UTF8,
    recursive: true,
  });
}

/** index_vault: incrementally embed new/changed notes and prune deleted ones. */
export async function indexVault(args: Record<string, unknown>): Promise<number> {
  const vault = args.vault as string;
  const ollamaUrl = args.ollamaUrl as string;
  const embedModel = args.embedModel as string;
  if (!vault || !ollamaUrl || !embedModel) return 0;

  const prev = await loadIndex(vault);
  const reusable = prev.model === embedModel ? prev.entries : {};
  const index: EmbeddingIndexFile = { model: embedModel, entries: { ...reusable } };

  const scan = await collectNotes(vault);
  const livePaths = new Set(scan.notes.map((n) => n.path));

  // Prune entries whose absence was established by a successful directory scan
  // before any periodic checkpoint so deleted notes cannot linger in partial saves.
  for (const p of Object.keys(index.entries)) {
    if (!livePaths.has(p) && isAbsenceConfirmed(p, scan)) {
      delete index.entries[p];
    }
  }

  let indexed = 0;
  for (const note of scan.notes) {
    let content: string;
    try {
      content = await readNoteContent(note.fullPath);
    } catch (readErr) {
      // Only remove the cached embedding when the note is confirmed missing;
      // preserve it across transient read errors.
      if (isNotFoundError(readErr)) {
        delete index.entries[note.path];
      } else {
        try {
          await Filesystem.stat({ path: note.fullPath, directory: VAULT_DIR });
        } catch (statErr) {
          if (isNotFoundError(statErr)) delete index.entries[note.path];
        }
      }
      continue;
    }
    if (!content.trim()) {
      delete index.entries[note.path];
      continue;
    }
    const hash = await contentHash(content);
    const existing = reusable[note.path];
    if (existing && existing.hash === hash && existing.vector.length > 0) {
      index.entries[note.path] = existing;
      continue;
    }
    try {
      const vector = await fetchEmbedding(ollamaUrl, embedModel, content);
      if (vector.length === 0) continue;
      index.entries[note.path] = { hash, vector };
      indexed++;
      if (indexed % 10 === 0) await saveIndex(vault, index);
    } catch (err) {
      console.warn(`mobileEmbeddings: failed to embed ${note.path}:`, err);
    }
  }

  await saveIndex(vault, index);
  return indexed;
}

/** get_index_stats: real counts from the on-device index (live notes only). */
export async function getIndexStats(args: Record<string, unknown>): Promise<{ indexed: number; total: number }> {
  const vault = args.vault as string;
  if (!vault) return { indexed: 0, total: 0 };
  try {
    const [index, scan] = await Promise.all([loadIndex(vault), collectNotes(vault)]);
    const live = new Set(scan.notes.map((n) => n.path));
    const indexedCount = Object.keys(index.entries).filter((p) => live.has(p)).length;
    return { indexed: indexedCount, total: scan.notes.length };
  } catch {
    return { indexed: 0, total: 0 };
  }
}

/** semantic_search: embed the query, cosine-rank against stored vectors. */
export async function semanticSearch(args: Record<string, unknown>): Promise<{
  path: string;
  title: string;
  score: number;
  snippet: string;
}[]> {
  const vault = args.vault as string;
  const query = args.query as string;
  const ollamaUrl = args.ollamaUrl as string;
  const embedModel = args.embedModel as string;
  const topK = (args.topK as number) ?? (args.k as number) ?? 10;
  if (!vault || !query || !ollamaUrl || !embedModel) return [];

  const index = await loadIndex(vault);
  if (index.model && index.model !== embedModel) return [];
  const paths = Object.keys(index.entries);
  if (paths.length === 0) return [];

  const queryVector = await fetchEmbedding(ollamaUrl, embedModel, query);
  if (queryVector.length === 0) return [];

  const scored = paths
    .map((p) => ({
      path: p,
      score: cosineSimilarity(queryVector, index.entries[p].vector),
    }))
    .filter((r) => r.score > 0);
  scored.sort((a, b) => b.score - a.score);

  const top = scored.slice(0, topK);
  const results = await Promise.all(
    top.map(async (r) => {
      let snippet = "";
      try {
        const raw = await readNoteContent(joinPath(vault, r.path));
        snippet = raw.replace(/^---[\s\S]*?---\r?\n/, "").replace(/\s+/g, " ").trim().slice(0, 200);
      } catch { /* deleted since indexing */ }
      const base = r.path.split("/").pop() ?? r.path;
      return { path: r.path, title: base.replace(/\.md$/i, ""), score: r.score, snippet };
    }),
  );
  return results;
}
