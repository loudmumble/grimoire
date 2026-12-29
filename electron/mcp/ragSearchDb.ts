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

/**
 * Pure-filesystem lexical chunk search fallback when `.grimoire/grimoire.db`
 * has not been indexed yet or `better-sqlite3` is unavailable.
 */
async function fallbackFilesystemChunkSearch(opts: RagChunkSearchOptions): Promise<RagChunkHit[]> {
  const vaultRoot = path.resolve(opts.vaultPath);
  const topK = Math.max(1, Math.min(20, opts.topK ?? 6));
  const maxPerNote = Math.max(1, opts.maxChunksPerNote ?? 2);
  const terms = [...new Set((opts.query.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? []))].slice(0, 16);
  if (terms.length === 0) return [];

  const relFiles: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 8 || relFiles.length >= 2000) return;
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
      } else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
        const rel = path.relative(vaultRoot, full).replace(/\\/g, "/");
        if (matchesFolderFilter(rel, opts.folder)) {
          relFiles.push(rel);
        }
      }
    }
  }
  await walk(vaultRoot, 0);

  const scored: Array<RagChunkHit & { rawScore: number }> = [];
  for (const rel of relFiles) {
    const content = await fsp.readFile(path.join(vaultRoot, rel), "utf-8").catch(() => "");
    if (!content.trim()) continue;
    const access = evaluateNoteAccess(rel, content, opts.policy);
    if (!access.allowed) continue;

    const title = titleFromPath(rel);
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
        path: rel,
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
            if (!matchesFolderFilter(r.note_path, opts.folder)) continue;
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
          if (!matchesFolderFilter(r.note_path, opts.folder)) continue;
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

    // Enforce live vault policy & verify file still exists on disk
    const results: RagChunkHit[] = [];
    const policyCache = new Map<string, ReturnType<typeof evaluateNoteAccess> | null>();

    for (const hit of fused) {
      if (results.length >= topK) break;
      let access = policyCache.get(hit.notePath);
      if (access === undefined) {
        const full = path.resolve(vaultRoot, hit.notePath);
        if (!full.startsWith(vaultRoot + path.sep) || !fs.existsSync(full)) {
          access = null;
        } else {
          const liveContent = await fsp.readFile(full, "utf-8").catch(() => null);
          access = liveContent === null ? null : evaluateNoteAccess(hit.notePath, liveContent, opts.policy);
        }
        policyCache.set(hit.notePath, access);
      }
      if (!access || !access.allowed) continue;

      results.push({
        path: hit.notePath,
        title: titleFromPath(hit.notePath),
        chunkIndex: hit.chunkIndex,
        headingPath: hit.headingPath || titleFromPath(hit.notePath),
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
