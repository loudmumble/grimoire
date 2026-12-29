import { ipcMain } from "electron";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { assertAllowedVault, isAllowedPath } from "./pathRegistry";
import { hasParentSegment } from "./pathSafety";
import {
  chunkMarkdownNote,
  evaluateNoteAccess,
  normalizeVector,
  stripMarkdownStealthChannels,
} from "../security";
import { searchVaultRagChunks, type RagChunkHit } from "../mcp/ragSearchDb";

const EMBED_BATCH_SIZE = 32;

function validateOllamaUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid Ollama URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Ollama URL must use http:// or https://");
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "169.254.169.254" || host === "metadata.google.internal") {
    throw new Error("Ollama URL host is not allowed");
  }
  return parsed.toString().replace(/\/+$/, "");
}

interface RustBridgeModule {
  rustIndexVault?: (
    vault: string,
    ollamaUrl: string,
    embedModel: string,
    onProgress: (progress: IndexProgress) => void
  ) => Promise<number>;
  rustSemanticSearch?: (
    vault: string,
    ollamaUrl: string,
    embedModel: string,
    query: string,
    topK: number
  ) => Promise<SearchResult[]>;
  rustHybridRagSearch?: (
    vault: string,
    ollamaUrl: string,
    embedModel: string,
    query: string,
    topK: number
  ) => Promise<RagChunkHit[]>;
  rustGetIndexStats?: (vault: string) => { indexed: number; total: number };
}

interface IndexProgress {
  indexed: number;
  skipped: number;
  total: number;
  current_path: string;
}

interface SearchResult {
  path: string;
  title: string;
  score: number;
  snippet: string;
}

let Database: typeof import("better-sqlite3");
// eslint-disable-next-line @typescript-eslint/no-require-imports
try { Database = require("better-sqlite3"); } catch { /* optional */ }

let RustBridge: RustBridgeModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  RustBridge = require("../grimoire_rust.node") as RustBridgeModule;
} catch (err) {
  console.warn("Rust AI bridge not available, falling back to JavaScript:", err);
}

function dbPath(vault: string): string {
  return path.join(vault, ".grimoire", "grimoire.db");
}

function openDb(vault: string) {
  if (!Database) throw new Error("better-sqlite3 not available");
  const dbFile = dbPath(vault);
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new Database(dbFile);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS embeddings (
      note_path    TEXT PRIMARY KEY,
      content_hash TEXT NOT NULL,
      embed_model  TEXT NOT NULL DEFAULT '',
      embedding    BLOB NOT NULL,
      updated_at   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS extractions (
      note_path    TEXT PRIMARY KEY,
      content_hash TEXT NOT NULL,
      extraction   TEXT NOT NULL,
      updated_at   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS note_chunks (
      chunk_id     TEXT PRIMARY KEY,
      note_path    TEXT NOT NULL,
      chunk_index  INTEGER NOT NULL,
      heading_path TEXT NOT NULL DEFAULT '',
      content_hash TEXT NOT NULL,
      embed_model  TEXT NOT NULL DEFAULT '',
      chunk_text   TEXT NOT NULL,
      embedding    BLOB NOT NULL,
      trust_tier   TEXT NOT NULL DEFAULT 'local-authored',
      source       TEXT NOT NULL DEFAULT 'local',
      updated_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_note_chunks_path ON note_chunks(note_path);
    CREATE INDEX IF NOT EXISTS idx_note_chunks_model ON note_chunks(embed_model);
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
      chunk_id UNINDEXED,
      note_path,
      heading_path,
      chunk_text,
      tokenize='porter unicode61'
    );
  `);
  try { db.exec("ALTER TABLE embeddings ADD COLUMN embed_model TEXT NOT NULL DEFAULT ''"); } catch { /* already exists */ }
  return db;
}

function contentHash(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

const SKIP_DIRS = [
  "node_modules", "target", "dist", "build", "__pycache__",
  ".cargo", ".rustup", "vendor", "venv", ".venv", ".tox",
];

function collectNotes(vaultRoot: string): { path: string; content: string }[] {
  const notes: { path: string; content: string }[] = [];
  function walk(dir: string, depth: number) {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.includes(e.name.toLowerCase())) continue;
        if (depth > 1) {
          try { if (fs.statSync(path.join(full, ".git")).isDirectory()) continue; } catch { /* ok */ }
        }
        walk(full, depth + 1);
      } else if (e.isFile() && e.name.endsWith(".md")) {
        const relative = path.relative(vaultRoot, full).replace(/\\/g, "/");
        if (relative.startsWith("consolidated/") || relative.includes("/consolidated/")) continue;
        try {
          const content = fs.readFileSync(full, "utf-8");
          if (!content.trim()) continue;
          notes.push({ path: relative, content });
        } catch { /* skip */ }
      }
    }
  }
  walk(vaultRoot, 0);
  return notes;
}

async function fetchEmbedding(ollamaUrl: string, model: string, text: string): Promise<number[]> {
  const truncated = text.length > 8000 ? text.slice(0, 8000) : text;
  const resp = await fetch(`${ollamaUrl}/api/embed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, input: truncated }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) throw new Error(`Ollama embedding failed: ${resp.status}`);
  const data = (await resp.json()) as { embeddings?: number[][] };
  return data.embeddings?.[0] ?? [];
}

async function fetchEmbeddingsBatchAligned(
  ollamaUrl: string,
  model: string,
  texts: string[],
): Promise<Array<number[] | null>> {
  if (texts.length === 0) return [];
  const results: Array<number[] | null> = [];
  const isLlamaCpp = ollamaUrl.includes("11435") || ollamaUrl.includes("llama.cpp");

  for (let offset = 0; offset < texts.length; offset += EMBED_BATCH_SIZE) {
    const batch = texts.slice(offset, offset + EMBED_BATCH_SIZE);
    let batchSucceeded = false;

    if (!isLlamaCpp && batch.length > 1) {
      try {
        const resp = await fetch(`${ollamaUrl}/api/embed`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, input: batch }),
          signal: AbortSignal.timeout(45_000),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { embeddings?: number[][] };
          if (Array.isArray(data.embeddings) && data.embeddings.length === batch.length) {
            for (const vec of data.embeddings) {
              results.push(Array.isArray(vec) && vec.length > 0 ? normalizeVector(vec) : null);
            }
            batchSucceeded = true;
          }
        }
      } catch {
        // Fall through to per-item aligned fallback
      }
    }

    if (!batchSucceeded) {
      for (const item of batch) {
        try {
          const vec = await fetchEmbedding(ollamaUrl, model, item);
          results.push(vec.length > 0 ? normalizeVector(vec) : null);
        } catch {
          results.push(null);
        }
      }
    }
  }

  return results;
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB) || 1);
}

function vecToBlob(vec: number[]): Buffer {
  const buf = Buffer.alloc(vec.length * 4);
  for (let i = 0; i < vec.length; i++) {
    buf.writeFloatLE(vec[i], i * 4);
  }
  return buf;
}

function blobToVec(buf: Buffer): number[] {
  const vec: number[] = [];
  for (let i = 0; i < buf.length; i += 4) {
    vec.push(buf.readFloatLE(i));
  }
  return vec;
}

function deleteNoteFromIndex(db: ReturnType<typeof openDb>, notePath: string): void {
  db.prepare("DELETE FROM embeddings WHERE note_path = ?").run(notePath);
  db.prepare("DELETE FROM note_chunks WHERE note_path = ?").run(notePath);
  db.prepare("DELETE FROM chunks_fts WHERE note_path = ?").run(notePath);
}

export function registerAIHandlers() {
  // The user's configured URL wins; otherwise fall back to the platform-global LLM registry
  // (SA_LLM_PROVIDERS → structured-anarchy/config/llm-providers.json) when grimoire runs in a
  // fleet/system context, then localhost. grimoire is desktop-side (co-located with the GPU), so
  // localhost is the correct standalone default — same contract as marshald/PA/report-ng.
  const resolveOllamaUrl = (supplied: string): string => {
    if (supplied && supplied.trim()) return supplied;
    const reg = process.env.SA_LLM_PROVIDERS;
    if (reg) {
      try {
        const cfg = JSON.parse(fs.readFileSync(reg, "utf-8"));
        const ollama = cfg?.config?.providers?.find(
          (p: { id?: string; baseUrl?: string; enabled?: boolean }) =>
            p.id === "ollama" && p.enabled && p.baseUrl
        );
        if (ollama?.baseUrl) return ollama.baseUrl as string;
      } catch {
        /* unreadable/absent → fall through */
      }
    }
    return "http://localhost:11434";
  };

  ipcMain.handle("index_vault", async (event, args: { vault: string; ollamaUrl: string; embedModel: string }) => {
    assertAllowedVault(args.vault);
    const ollamaUrl = validateOllamaUrl(resolveOllamaUrl(args.ollamaUrl));
    const sender = event.sender;
    if (RustBridge?.rustIndexVault) {
      try {
        return await RustBridge.rustIndexVault(
          args.vault,
          ollamaUrl,
          args.embedModel,
          (progress: IndexProgress) => {
            if (!sender.isDestroyed()) sender.send("index://progress", progress);
          }
        );
      } catch (err) {
        console.error("Rust indexing failed, falling back to JS:", err);
      }
    }

    const db = openDb(args.vault);
    try {
      const notes = collectNotes(args.vault);
      const allowedNotes: Array<{
        path: string;
        content: string;
        hash: string;
        trust: string;
        source: string;
      }> = [];

      for (const note of notes) {
        const access = evaluateNoteAccess(note.path, note.content, { includeExternalIngested: true });
        if (!access.allowed) continue;
        allowedNotes.push({
          path: note.path,
          content: note.content,
          hash: contentHash(note.content),
          trust: access.provenance.trust,
          source: access.provenance.source,
        });
      }

      const live = new Set(allowedNotes.map((n) => n.path));
      const existingPaths = new Set<string>([
        ...(db.prepare("SELECT note_path FROM embeddings").all() as { note_path: string }[]).map((r) => r.note_path),
        ...(db.prepare("SELECT DISTINCT note_path FROM note_chunks").all() as { note_path: string }[]).map((r) => r.note_path),
      ]);
      db.transaction(() => {
        for (const p of existingPaths) {
          if (!live.has(p)) deleteNoteFromIndex(db, p);
        }
      })();

      let indexed = 0;
      let skipped = 0;

      const getChunkStmt = db.prepare(
        "SELECT 1 FROM note_chunks WHERE note_path = ? AND content_hash = ? AND embed_model = ? LIMIT 1",
      );

      interface PendingNote {
        path: string;
        hash: string;
        trust: string;
        source: string;
        chunks: ReturnType<typeof chunkMarkdownNote>;
      }
      const pendingNotes: PendingNote[] = [];

      for (const note of allowedNotes) {
        const existing = getChunkStmt.get(note.path, note.hash, args.embedModel);
        if (existing) {
          skipped++;
          continue;
        }
        const title = path.basename(note.path).replace(/\.md$/i, "");
        const chunks = chunkMarkdownNote(note.content, { title, sanitize: true });
        if (chunks.length === 0) {
          skipped++;
          continue;
        }
        pendingNotes.push({
          path: note.path,
          hash: note.hash,
          trust: note.trust,
          source: note.source,
          chunks,
        });
      }

      const flatTexts: string[] = [];
      const flatMap: Array<{ noteIdx: number; chunkIdx: number }> = [];
      pendingNotes.forEach((n, ni) => {
        n.chunks.forEach((ch, ci) => {
          flatTexts.push(ch.headingPath ? `${ch.headingPath}\n${ch.text}` : ch.text);
          flatMap.push({ noteIdx: ni, chunkIdx: ci });
        });
      });

      const alignedVecs = await fetchEmbeddingsBatchAligned(ollamaUrl, args.embedModel, flatTexts);
      const vecGrid: Array<Array<number[] | null>> = pendingNotes.map((n) => new Array(n.chunks.length).fill(null));
      flatMap.forEach((loc, i) => {
        vecGrid[loc.noteIdx][loc.chunkIdx] = alignedVecs[i] ?? null;
      });

      const insertChunk = db.prepare(
        `INSERT OR REPLACE INTO note_chunks
         (chunk_id, note_path, chunk_index, heading_path, content_hash, embed_model, chunk_text, embedding, trust_tier, source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertFts = db.prepare(
        "INSERT INTO chunks_fts (chunk_id, note_path, heading_path, chunk_text) VALUES (?, ?, ?, ?)",
      );
      const upsertEmb = db.prepare(
        "INSERT OR REPLACE INTO embeddings (note_path, content_hash, embed_model, embedding, updated_at) VALUES (?, ?, ?, ?, ?)",
      );

      const ts = Math.floor(Date.now() / 1000);
      db.transaction(() => {
        pendingNotes.forEach((n, ni) => {
          deleteNoteFromIndex(db, n.path);
          let firstVec: number[] | null = null;
          n.chunks.forEach((ch, ci) => {
            const vec = vecGrid[ni][ci];
            if (!firstVec && vec) firstVec = vec;
            const chunkId = `${n.path}#${ch.chunkIndex}`;
            const blob = vec ? vecToBlob(vec) : Buffer.alloc(0);
            insertChunk.run(
              chunkId,
              n.path,
              ch.chunkIndex,
              ch.headingPath,
              n.hash,
              args.embedModel,
              ch.text,
              blob,
              n.trust,
              n.source,
              ts,
            );
            insertFts.run(chunkId, n.path, ch.headingPath, ch.text);
          });
          if (firstVec) {
            upsertEmb.run(n.path, n.hash, args.embedModel, vecToBlob(firstVec), ts);
          }
          indexed++;
        });
      })();

      if (!sender.isDestroyed()) {
        sender.send("index://progress", {
          indexed,
          skipped,
          total: allowedNotes.length,
          current_path: "",
        });
      }
      return indexed;
    } finally {
      db.close();
    }
  });

  ipcMain.handle("index_note", async (_event, args: {
    vault: string;
    path: string;
    ollamaUrl: string;
    embedModel: string;
  }) => {
    assertAllowedVault(args.vault);
    const ollamaUrl = validateOllamaUrl(resolveOllamaUrl(args.ollamaUrl));
    const canonicalRoot = fs.realpathSync(args.vault);
    const full = path.resolve(canonicalRoot, args.path);
    if (!full.startsWith(canonicalRoot + path.sep)) {
      throw new Error("Path traversal blocked");
    }
    const db = openDb(args.vault);
    try {
      if (!fs.existsSync(full)) {
        deleteNoteFromIndex(db, args.path);
        return { indexed: false };
      }
      const canonicalFull = fs.realpathSync(full);
      if (!canonicalFull.startsWith(canonicalRoot + path.sep)) {
        throw new Error("Path traversal blocked");
      }

      const content = fs.readFileSync(canonicalFull, "utf-8");
      const access = evaluateNoteAccess(args.path, content, { includeExternalIngested: true });
      if (!access.allowed || !content.trim()) {
        deleteNoteFromIndex(db, args.path);
        return { indexed: false, skipped: true };
      }

      const hash = contentHash(content);
      const existing = db
        .prepare("SELECT 1 FROM note_chunks WHERE note_path = ? AND content_hash = ? AND embed_model = ? LIMIT 1")
        .get(args.path, hash, args.embedModel);
      if (existing) {
        return { indexed: false, skipped: true };
      }

      const title = path.basename(args.path).replace(/\.md$/i, "");
      const chunks = chunkMarkdownNote(content, { title, sanitize: true });
      if (chunks.length === 0) {
        deleteNoteFromIndex(db, args.path);
        return { indexed: false, skipped: true };
      }

      const inputs = chunks.map((c) => (c.headingPath ? `${c.headingPath}\n${c.text}` : c.text));
      const vecs = await fetchEmbeddingsBatchAligned(ollamaUrl, args.embedModel, inputs);
      const ts = Math.floor(Date.now() / 1000);

      db.transaction(() => {
        deleteNoteFromIndex(db, args.path);
        let firstVec: number[] | null = null;
        chunks.forEach((ch, ci) => {
          const vec = vecs[ci];
          if (!firstVec && vec) firstVec = vec;
          const chunkId = `${args.path}#${ch.chunkIndex}`;
          db.prepare(
            `INSERT OR REPLACE INTO note_chunks
             (chunk_id, note_path, chunk_index, heading_path, content_hash, embed_model, chunk_text, embedding, trust_tier, source, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            chunkId,
            args.path,
            ch.chunkIndex,
            ch.headingPath,
            hash,
            args.embedModel,
            ch.text,
            vec ? vecToBlob(vec) : Buffer.alloc(0),
            access.provenance.trust,
            access.provenance.source,
            ts,
          );
          db.prepare(
            "INSERT INTO chunks_fts (chunk_id, note_path, heading_path, chunk_text) VALUES (?, ?, ?, ?)",
          ).run(chunkId, args.path, ch.headingPath, ch.text);
        });
        if (firstVec) {
          db.prepare(
            "INSERT OR REPLACE INTO embeddings (note_path, content_hash, embed_model, embedding, updated_at) VALUES (?, ?, ?, ?, ?)",
          ).run(args.path, hash, args.embedModel, vecToBlob(firstVec), ts);
        }
      })();
      return { indexed: true };
    } finally {
      db.close();
    }
  });

  ipcMain.handle("get_index_stats", async (_event, args: { vault: string }) => {
    assertAllowedVault(args.vault);
    if (RustBridge?.rustGetIndexStats) {
      try { return RustBridge.rustGetIndexStats(args.vault); } catch (err) { console.warn("Rust get_index_stats failed:", err); }
    }
    try {
      const db = openDb(args.vault);
      const notes = collectNotes(args.vault);
      const live = new Set(notes.map((n) => n.path));
      const embRows = db.prepare("SELECT note_path FROM embeddings").all() as { note_path: string }[];
      const chunkRows = db.prepare("SELECT DISTINCT note_path FROM note_chunks").all() as { note_path: string }[];
      db.close();
      const indexedSet = new Set<string>([
        ...embRows.map((r) => r.note_path),
        ...chunkRows.map((r) => r.note_path),
      ]);
      return { indexed: [...indexedSet].filter((p) => live.has(p)).length, total: notes.length };
    } catch {
      return { indexed: 0, total: 0 };
    }
  });

  ipcMain.handle("hybrid_rag_search", async (_event, args: {
    vault: string;
    query: string;
    ollamaUrl?: string;
    embedModel?: string;
    topK?: number;
    k?: number;
    folder?: string;
    mode?: "hybrid" | "keyword";
  }) => {
    assertAllowedVault(args.vault);
    const limit = Math.max(1, Math.min(20, args.topK ?? args.k ?? 8));
    let ollamaUrl = "";
    if (args.mode !== "keyword") {
      try {
        ollamaUrl = validateOllamaUrl(resolveOllamaUrl(args.ollamaUrl ?? ""));
      } catch {
        ollamaUrl = "";
      }
    }

    if (!args.folder && args.mode !== "keyword" && RustBridge?.rustHybridRagSearch && ollamaUrl && args.embedModel) {
      try {
        return await RustBridge.rustHybridRagSearch(
          args.vault,
          ollamaUrl,
          args.embedModel,
          args.query,
          limit,
        );
      } catch (err) {
        console.warn("Rust hybrid_rag_search failed, falling back to JS:", err);
      }
    }

    return searchVaultRagChunks({
      vaultPath: args.vault,
      query: args.query,
      topK: limit,
      folder: args.folder,
      mode: args.mode ?? "hybrid",
      ollamaUrl: ollamaUrl || undefined,
      embedModel: args.embedModel,
      policy: { includeExternalIngested: true },
    });
  });

  ipcMain.handle("semantic_search", async (_event, args: {
    vault: string; query: string; ollamaUrl: string; embedModel: string; topK?: number; k?: number;
  }) => {
    assertAllowedVault(args.vault);
    const limit = args.topK ?? args.k ?? 10;
    const ollamaUrl = validateOllamaUrl(resolveOllamaUrl(args.ollamaUrl));
    if (RustBridge?.rustSemanticSearch) {
      try {
        return await RustBridge.rustSemanticSearch(
          args.vault,
          ollamaUrl,
          args.embedModel,
          args.query,
          limit
        );
      } catch (err) {
        console.error("Rust semantic_search failed:", err);
      }
    }

    // Prefer hybrid chunked retrieval when note_chunks exist
    const hybridHits = await searchVaultRagChunks({
      vaultPath: args.vault,
      query: args.query,
      topK: limit,
      ollamaUrl,
      embedModel: args.embedModel,
      policy: { includeExternalIngested: true },
    }).catch(() => []);
    if (hybridHits.length > 0) {
      const seen = new Set<string>();
      const deduped: SearchResult[] = [];
      for (const h of hybridHits) {
        if (seen.has(h.path)) continue;
        seen.add(h.path);
        deduped.push({ path: h.path, title: h.title, score: h.score, snippet: h.snippet });
      }
      return deduped;
    }

    const db = openDb(args.vault);
    try {
      const topK = limit;
      const queryEmbedding = await fetchEmbedding(ollamaUrl, args.embedModel, args.query);

      const rows = db.prepare(
        "SELECT note_path, embedding FROM embeddings WHERE embed_model = ?"
      ).all(args.embedModel) as {
        note_path: string; embedding: Buffer;
      }[];

      const scored = rows.map((row) => ({
        path: row.note_path,
        score: cosineSimilarity(queryEmbedding, blobToVec(row.embedding)),
      }));

      scored.sort((a, b) => b.score - a.score);
      const out: SearchResult[] = [];
      for (const r of scored.slice(0, topK).filter((x) => x.score > 0)) {
        let snippet = "";
        try {
          if (r.path && !path.isAbsolute(r.path) && !hasParentSegment(r.path)) {
            const full = path.resolve(args.vault, r.path);
            if (isAllowedPath(full)) {
              const raw = fs.readFileSync(full, "utf-8");
              if (!evaluateNoteAccess(r.path, raw, { includeExternalIngested: true }).allowed) {
                continue;
              }
              snippet = stripMarkdownStealthChannels(raw).text
                .replace(/^---[\s\S]*?---\r?\n/, "").replace(/\s+/g, " ").trim().slice(0, 200);
            }
          }
        } catch { /* deleted since indexing */ }
        out.push({ path: r.path, title: path.basename(r.path).replace(/\.md$/i, ""), score: r.score, snippet });
      }
      return out;
    } finally {
      db.close();
    }
  });
}
