import { ipcMain } from "electron";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { assertAllowedVault, isAllowedPath } from "./pathRegistry";
import { hasParentSegment } from "./pathSafety";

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
  });
  if (!resp.ok) throw new Error(`Ollama embedding failed: ${resp.status}`);
  const data = await resp.json() as { embeddings?: number[][] };
  return data.embeddings?.[0] ?? [];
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
      const live = new Set(notes.map((n) => n.path));
      const existingPaths = db.prepare("SELECT note_path FROM embeddings").all() as { note_path: string }[];
      const del = db.prepare("DELETE FROM embeddings WHERE note_path = ?");
      db.transaction(() => { for (const r of existingPaths) if (!live.has(r.note_path)) del.run(r.note_path); })();
      let indexed = 0;
      let skipped = 0;

      const getStmt = db.prepare("SELECT content_hash FROM embeddings WHERE note_path = ? AND embed_model = ?");
      const upsertStmt = db.prepare(
        "INSERT OR REPLACE INTO embeddings (note_path, content_hash, embed_model, embedding, updated_at) VALUES (?, ?, ?, ?, ?)"
      );

      for (const note of notes) {
        const hash = contentHash(note.content);
        const existing = getStmt.get(note.path, args.embedModel) as { content_hash: string } | undefined;
        if (existing?.content_hash === hash) {
          skipped++;
          continue;
        }

        try {
          const embedding = await fetchEmbedding(ollamaUrl, args.embedModel, note.content);
          const blob = vecToBlob(embedding);
          upsertStmt.run(note.path, hash, args.embedModel, blob, Date.now());
          indexed++;

          if (!sender.isDestroyed()) {
            sender.send("index://progress", {
              indexed,
              skipped,
              total: notes.length,
              current_path: note.path,
            });
          }
        } catch (err) {
          console.warn(`Failed to embed ${note.path}:`, err);
        }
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
    if (!fs.existsSync(full)) return { indexed: false };
    const canonicalFull = fs.realpathSync(full);
    if (!canonicalFull.startsWith(canonicalRoot + path.sep)) {
      throw new Error("Path traversal blocked");
    }

    const content = fs.readFileSync(canonicalFull, "utf-8");
    const hash = contentHash(content);
    const db = openDb(args.vault);
    try {
      const getStmt = db.prepare("SELECT content_hash FROM embeddings WHERE note_path = ? AND embed_model = ?");
      const existing = getStmt.get(args.path, args.embedModel) as { content_hash: string } | undefined;
      if (existing?.content_hash === hash) {
        return { indexed: false, skipped: true };
      }
      const embedding = await fetchEmbedding(ollamaUrl, args.embedModel, content);
      const blob = vecToBlob(embedding);
      db.prepare(
        "INSERT OR REPLACE INTO embeddings (note_path, content_hash, embed_model, embedding, updated_at) VALUES (?, ?, ?, ?, ?)"
      ).run(args.path, hash, args.embedModel, blob, Date.now());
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
      const rows = db.prepare("SELECT note_path FROM embeddings").all() as { note_path: string }[];
      db.close();
      return { indexed: rows.filter((r) => live.has(r.note_path)).length, total: notes.length };
    } catch {
      return { indexed: 0, total: 0 };
    }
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
      return scored.slice(0, topK).filter((r) => r.score > 0).map((r) => {
        let snippet = "";
        try {
          if (r.path && !path.isAbsolute(r.path) && !hasParentSegment(r.path)) {
            const full = path.resolve(args.vault, r.path);
            if (isAllowedPath(full)) {
              snippet = fs.readFileSync(full, "utf-8")
                .replace(/^---[\s\S]*?---\r?\n/, "").replace(/\s+/g, " ").trim().slice(0, 200);
            }
          }
        } catch { /* deleted since indexing */ }
        return { path: r.path, title: path.basename(r.path).replace(/\.md$/i, ""), score: r.score, snippet };
      });
    } finally {
      db.close();
    }
  });
}
