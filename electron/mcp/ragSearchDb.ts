/**
 * ragSearchDb.ts — Read-only Hybrid Note RAG query engine for MCP & JS fallback.
 *
 * Pure Node (zero Electron imports) so both `electron/ipc/agentBridge.ts` and
 * the standalone stdio MCP server (`scripts/grimoire-mcp.mjs`) can run fast
 * chunked FTS5 BM25 + semantic vector RRF retrieval against `.grimoire/grimoire.db`.
 *
 * Graceful degradation:
 *  - When `note_chunks` + `chunks_fts` exist in `.grimoire/grimoire.db`, queries
 *    FTS5 BM25 (< 5ms) and optionally fuses with unit-normalized vector dot
 *    product via Reciprocal Rank Fusion.
 *  - When no SQLite index exists yet (or `better-sqlite3` is absent), falls back
 *    to policy-filtered heading-aware chunking + lexical scoring directly over
 *    vault `.md` files so `rag_search` always works out of the box.
 */

import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import {
  chunkMarkdownNote,
  dotProduct,
  evaluateNoteAccess,
  fuseHybridScores,
  normalizeVector,
  type NoteTrustTier,
  type RankedChunkCandidate,
  type VaultAiPolicy,
} from "../security";
import { canonicalizeNearestExisting, resolveCanonicalVaultPath } from "../ipc/urlGuard";

let BetterSqlite3: typeof import("better-sqlite3") | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  BetterSqlite3 = require("better-sqlite3") as typeof import("better-sqlite3");
} catch {
  BetterSqlite3 = null;
}

export interface RagChunkSearchOptions {
  vaultPath: string;
  query: string;
  topK?: number;
  folder?: string;
  mode?: "hybrid" | "keyword";
  ollamaUrl?: string;
  embedModel?: string;
  policy?: VaultAiPolicy;
  maxChunksPerNote?: number;
}

export interface RagChunkHit {
  path: string;
  title: string;
  chunkIndex: number;
  headingPath: string;
  score: number;
  snippet: string;
  chunkText: string;
  trust: NoteTrustTier;
  source: string;
}

const SKIP_DIRS = new Set([".git", "node_modules", ".grimoire", ".obsidian", ".trash", "dist", "build"]);

function blobToVec(buf: Buffer): number[] {
  const vec = new Array<number>(Math.floor(buf.length / 4));
  for (let i = 0; i < vec.length; i++) {
    vec[i] = buf.readFloatLE(i * 4);
  }
  return vec;
}

/**
 * Convert a free-text user query into a safe FTS5 MATCH expression (OR-joined
 * quoted tokens) so punctuation, quotes, or FTS5 operators never throw syntax errors.
 */
export function buildSafeFtsQuery(rawQuery: string): string {
  const tokens = rawQuery
    .toLowerCase()
    .match(/[a-z0-9_]{2,}/g);
  if (!tokens || tokens.length === 0) return "";
  const unique = [...new Set(tokens)].slice(0, 16);
  return unique.map((t) => `"${t}"`).join(" OR ");
}

async function fetchQueryEmbedding(
  ollamaUrl: string,
  embedModel: string,
  query: string,
): Promise<number[] | null> {
  const base = ollamaUrl.trim().replace(/\/+$/, "");
  if (!base || !embedModel.trim()) return null;
  try {
    const resp = await fetch(`${base}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: embedModel, input: query }),
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { embeddings?: number[][] };
    const vec = data.embeddings?.[0];
    return vec && vec.length > 0 ? normalizeVector(vec) : null;
  } catch {
    return null;
  }
}

function matchesFolderFilter(relPath: string, folder?: string): boolean {
  if (!folder?.trim()) return true;
  const normFolder = folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
  if (!normFolder) return true;
  const normPath = relPath.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
  return normPath === normFolder || normPath.startsWith(`${normFolder}/`);
}

function titleFromPath(relPath: string): string {
  return path.basename(relPath).replace(/\.md$/i, "");
}

function makeSnippet(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 220);
}

function resolveLiveCanonicalNote(
  vaultRoot: string,
  rawRelPath: string,
): { canonicalFull: string; canonicalRel: string } | null {
  let full: string;
  try {
    full = resolveCanonicalVaultPath(vaultRoot, rawRelPath);
  } catch {
    return null;
  }
  if (!fs.existsSync(full)) return null;
  let canonicalRoot: string;
  let canonicalFull: string;
  try {
    canonicalRoot = canonicalizeNearestExisting(vaultRoot);
    canonicalFull = fs.realpathSync(full);
    if (!fs.statSync(canonicalFull).isFile()) return null;
  } catch {
    return null;
  }
  if (canonicalFull === canonicalRoot || !canonicalFull.startsWith(canonicalRoot + path.sep)) {
    return null;
  }
  const canonicalRel = path.relative(canonicalRoot, canonicalFull).replace(/\\/g, "/");
  if (
    !canonicalRel ||
    canonicalRel === "." ||
    canonicalRel.startsWith("..") ||
    path.isAbsolute(canonicalRel) ||
    canonicalRel === ".grimoire" ||
    canonicalRel.startsWith(".grimoire/")
  ) {
    return null;
  }
  return { canonicalFull, canonicalRel };
}

function resolveCanonicalFolderFilter(vaultRoot: string, folder?: string): string | undefined | null {
  const trimmed = folder?.trim();
  if (!trimmed) return undefined;
  try {
    const canonicalRoot = canonicalizeNearestExisting(vaultRoot);
    const full = resolveCanonicalVaultPath(vaultRoot, trimmed);
    const canonicalDir = canonicalizeNearestExisting(full);
    if (canonicalDir !== canonicalRoot && !canonicalDir.startsWith(canonicalRoot + path.sep)) {
      return null;
    }
    const rel = path.relative(canonicalRoot, canonicalDir).replace(/\\/g, "/");
    if (rel === ".grimoire" || rel.startsWith(".grimoire/")) {
      return null;
    }
    return rel === "." ? "" : rel;
  } catch {
    return null;
  }
}

/**
 * Pure-filesystem lexical chunk search fallback when `.grimoire/grimoire.db`
 * has not been indexed yet or `better-sqlite3` is unavailable.
 */
async function fallbackFilesystemChunkSearch(opts: RagChunkSearchOptions): Promise<RagChunkHit[]> {
  const vaultRoot = path.resolve(opts.vaultPath);
  const canonicalRoot = canonicalizeNearestExisting(vaultRoot);
  const canonicalFolder = resolveCanonicalFolderFilter(vaultRoot, opts.folder);
  if (canonicalFolder === null) return [];

  const startDir = canonicalFolder ? path.join(canonicalRoot, canonicalFolder) : canonicalRoot;
  if (!fs.existsSync(startDir)) return [];

  const topK = Math.max(1, Math.min(20, opts.topK ?? 6));
  const maxPerNote = Math.max(1, opts.maxChunksPerNote ?? 2);
  const terms = [...new Set((opts.query.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? []))].slice(0, 16);
  if (terms.length === 0) return [];

  const canonicalFiles = new Map<string, string>();
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 8 || canonicalFiles.size >= 2000) return;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(full, depth + 1);
      } else if ((e.isFile() || e.isSymbolicLink()) && e.name.toLowerCase().endsWith(".md")) {
        const lexicalRel = path.relative(canonicalRoot, full).replace(/\\/g, "/");
        const resolved = resolveLiveCanonicalNote(vaultRoot, lexicalRel);
        if (resolved && !canonicalFiles.has(resolved.canonicalRel)) {
          canonicalFiles.set(resolved.canonicalRel, resolved.canonicalFull);
        }
      }
    }
  }
  await walk(startDir, 0);

  const scored: Array<RagChunkHit & { rawScore: number }> = [];
  for (const [canonicalRel, canonicalFull] of canonicalFiles.entries()) {
    const content = await fsp.readFile(canonicalFull, "utf-8").catch(() => "");
    if (!content.trim()) continue;
    const access = evaluateNoteAccess(canonicalRel, content, opts.policy);
    if (!access.allowed) continue;

    const title = titleFromPath(canonicalRel);
    const chunks = chunkMarkdownNote(content, { title, sanitize: true });
    for (const ch of chunks) {
      const hay = `${ch.headingPath}\n${ch.text}`.toLowerCase();
      let matchedTerms = 0;
      let tf = 0;
      for (const t of terms) {
        if (!hay.includes(t)) continue;
        matchedTerms++;
        let idx = 0;
        while ((idx = hay.indexOf(t, idx)) !== -1) {
          tf++;
          idx += t.length;
        }
        if (ch.headingPath.toLowerCase().includes(t)) tf += 2;
      }
      if (matchedTerms === 0) continue;
      const rawScore = matchedTerms * 3 + Math.log1p(tf);
      scored.push({
        path: canonicalRel,
        title,
        chunkIndex: ch.chunkIndex,
        headingPath: ch.headingPath,
        score: rawScore,
        rawScore,
        snippet: makeSnippet(ch.text),
        chunkText: ch.text,
        trust: access.provenance.trust,
        source: access.provenance.source,
      });
    }
  }

  scored.sort((a, b) => b.rawScore - a.rawScore || a.path.localeCompare(b.path) || a.chunkIndex - b.chunkIndex);
  const perNote = new Map<string, number>();
  const out: RagChunkHit[] = [];
  for (const hit of scored) {
    if (out.length >= topK) break;
    const n = perNote.get(hit.path) ?? 0;
    if (n >= maxPerNote) continue;
    perNote.set(hit.path, n + 1);
    out.push({
      path: hit.path,
      title: hit.title,
      chunkIndex: hit.chunkIndex,
      headingPath: hit.headingPath,
      score: Number(hit.score.toFixed(4)),
      snippet: hit.snippet,
      chunkText: hit.chunkText,
      trust: hit.trust,
      source: hit.source,
    });
  }
  return out;
}

/**
 * Execute Hybrid Note RAG search (SQLite FTS5 BM25 + semantic unit-vector dot
 * product fused via Reciprocal Rank Fusion) with deterministic vault policy
 * filtering and graceful fallback when unindexed or offline.
 */
export async function searchVaultRagChunks(opts: RagChunkSearchOptions): Promise<RagChunkHit[]> {
  const query = (opts.query ?? "").trim();
  if (!query) return [];
  const topK = Math.max(1, Math.min(20, opts.topK ?? 6));
  const maxPerNote = Math.max(1, opts.maxChunksPerNote ?? 2);
  const vaultRoot = path.resolve(opts.vaultPath);
  const canonicalFolder = resolveCanonicalFolderFilter(vaultRoot, opts.folder);
  if (canonicalFolder === null) return [];
  const dbFile = path.join(vaultRoot, ".grimoire", "grimoire.db");

  if (!BetterSqlite3 || !fs.existsSync(dbFile)) {
    return fallbackFilesystemChunkSearch(opts);
  }

  let db: InstanceType<typeof import("better-sqlite3")>;
  try {
    db = new BetterSqlite3(dbFile, { readonly: true, fileMustExist: true });
  } catch {
    return fallbackFilesystemChunkSearch(opts);
  }

  const matchesRequestedFolder = (notePath: string): boolean =>
    matchesFolderFilter(notePath, opts.folder) ||
    (canonicalFolder !== undefined && matchesFolderFilter(notePath, canonicalFolder));

  try {
    // Check whether the upgraded `note_chunks` table exists and is populated
    const tableRow = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='note_chunks'")
      .get() as { name: string } | undefined;
    if (!tableRow) {
      return fallbackFilesystemChunkSearch(opts);
    }

    const chunkCount = (db.prepare("SELECT COUNT(*) as c FROM note_chunks").get() as { c: number }).c;
    if (chunkCount === 0) {
      return fallbackFilesystemChunkSearch(opts);
    }

    const candidateLimit = Math.max(30, topK * 6);
    const lexicalCandidates: RankedChunkCandidate[] = [];
    const vectorCandidates: RankedChunkCandidate[] = [];

    // 1. FTS5 BM25 lexical search (< 3ms)
    const ftsQuery = buildSafeFtsQuery(query);
    if (ftsQuery) {
      const ftsExists = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='chunks_fts'")
        .get() as { name: string } | undefined;
      if (ftsExists) {
        try {
          const rows = db
            .prepare(
              `SELECT c.chunk_id, c.note_path, c.chunk_index, c.heading_path, c.chunk_text, c.trust_tier, c.source,
                      bm25(chunks_fts, 0.5, 2.0, 1.0) AS rank
               FROM chunks_fts
               JOIN note_chunks c ON c.chunk_id = chunks_fts.chunk_id
               WHERE chunks_fts MATCH ?
               ORDER BY rank ASC
               LIMIT ?`,
            )
            .all(ftsQuery, candidateLimit) as Array<{
            chunk_id: string;
            note_path: string;
            chunk_index: number;
            heading_path: string;
            chunk_text: string;
            trust_tier: string;
            source: string;
            rank: number;
          }>;

          for (const r of rows) {
            if (!matchesRequestedFolder(r.note_path)) continue;
            lexicalCandidates.push({
              chunkId: r.chunk_id,
              notePath: r.note_path,
              chunkIndex: r.chunk_index,
              headingPath: r.heading_path,
              text: r.chunk_text,
              trust: r.trust_tier,
              source: r.source,
              rawScore: -r.rank,
            });
          }
        } catch {
          // FTS syntax or version issue — continue to vector / fallback
        }
      }
    }

    // 2. Semantic vector dot-product search (when mode !== "keyword" and embed server reachable)
    if (opts.mode !== "keyword" && opts.ollamaUrl && opts.embedModel) {
      const qVec = await fetchQueryEmbedding(opts.ollamaUrl, opts.embedModel, query);
      if (qVec && qVec.length > 0) {
        const rows = db
          .prepare(
            `SELECT chunk_id, note_path, chunk_index, heading_path, chunk_text, embedding, trust_tier, source
             FROM note_chunks
             WHERE embed_model = ? AND length(embedding) > 0`,
          )
          .all(opts.embedModel) as Array<{
          chunk_id: string;
          note_path: string;
          chunk_index: number;
          heading_path: string;
          chunk_text: string;
          embedding: Buffer;
          trust_tier: string;
          source: string;
        }>;

        const scoredVec: Array<{ row: (typeof rows)[number]; score: number }> = [];
        for (const r of rows) {
          if (!matchesRequestedFolder(r.note_path)) continue;
          const vec = blobToVec(r.embedding);
          if (vec.length !== qVec.length) continue;
          const sim = dotProduct(qVec, vec);
          if (sim > 0.05) scoredVec.push({ row: r, score: sim });
        }
        scoredVec.sort((a, b) => b.score - a.score);
        for (const item of scoredVec.slice(0, candidateLimit)) {
          vectorCandidates.push({
            chunkId: item.row.chunk_id,
            notePath: item.row.note_path,
            chunkIndex: item.row.chunk_index,
            headingPath: item.row.heading_path,
            text: item.row.chunk_text,
            trust: item.row.trust_tier,
            source: item.row.source,
            rawScore: item.score,
          });
        }
      }
    }

    if (lexicalCandidates.length === 0 && vectorCandidates.length === 0) {
      return [];
    }

    // Fuse with RRF (fetch extra before live policy filtering)
    const fused = fuseHybridScores(vectorCandidates, lexicalCandidates, {
      topK: topK * 3,
      maxChunksPerNote: maxPerNote,
    });

    // Enforce live vault policy against canonical targets & verify files still exist on disk
    const results: RagChunkHit[] = [];
    const seenChunks = new Set<string>();
    const perCanonicalNote = new Map<string, number>();
    const policyCache = new Map<
      string,
      { canonicalRel: string; access: ReturnType<typeof evaluateNoteAccess> } | null
    >();

    for (const hit of fused) {
      if (results.length >= topK) break;
      let resolved = policyCache.get(hit.notePath);
      if (resolved === undefined) {
        const target = resolveLiveCanonicalNote(vaultRoot, hit.notePath);
        if (!target) {
          resolved = null;
        } else {
          const liveContent = await fsp.readFile(target.canonicalFull, "utf-8").catch(() => null);
          resolved =
            liveContent === null
              ? null
              : {
                  canonicalRel: target.canonicalRel,
                  access: evaluateNoteAccess(target.canonicalRel, liveContent, opts.policy),
                };
        }
        policyCache.set(hit.notePath, resolved);
      }
      if (!resolved || !resolved.access.allowed) continue;

      const { canonicalRel, access } = resolved;
      const chunkKey = `${canonicalRel}#${hit.chunkIndex}`;
      if (seenChunks.has(chunkKey)) continue;
      const noteCount = perCanonicalNote.get(canonicalRel) ?? 0;
      if (noteCount >= maxPerNote) continue;
      seenChunks.add(chunkKey);
      perCanonicalNote.set(canonicalRel, noteCount + 1);

      results.push({
        path: canonicalRel,
        title: titleFromPath(canonicalRel),
        chunkIndex: hit.chunkIndex,
        headingPath: hit.headingPath || titleFromPath(canonicalRel),
        score: Number(hit.score.toFixed(4)),
        snippet: makeSnippet(hit.text),
        chunkText: hit.text,
        trust: access.provenance.trust,
        source: access.provenance.source,
      });
    }

    return results;
  } finally {
    db.close();
  }
}
