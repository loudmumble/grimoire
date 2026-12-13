/**
 * Grimoire Model Context Protocol (MCP) Core Engine.
 *
 * Implements JSON-RPC 2.0 MCP (`2024-11-05`) over any transport (stdio CLI for
 * Claude Code / Claude Desktop / Antigravity, or loopback HTTP for Grokbot and
 * custom agents).
 *
 * Security invariants:
 *   - Read-only by default (`allowWrite: false`); mutating tools reject calls
 *     unless the user explicitly enables write access.
 *   - Canonical vault path containment on every read and write.
 *   - Atomic temp+rename writes so Grimoire's file watcher reloads cleanly.
 */

import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import crypto from "crypto";
import { resolveCanonicalVaultPath, canonicalizeNearestExisting } from "../ipc/urlGuard";

function localDateStr(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const mcpWriteQueues = new Map<string, Promise<unknown>>();
function enqueueMcpWrite<T>(fullPath: string, task: () => Promise<T>): Promise<T> {
  const key = canonicalizeNearestExisting(fullPath);
  const prev = mcpWriteQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const cleanup = next
    .then(() => undefined, () => undefined)
    .finally(() => {
      if (mcpWriteQueues.get(key) === cleanup) {
        mcpWriteQueues.delete(key);
      }
    });
  mcpWriteQueues.set(key, cleanup);
  return next;
}

async function atomicWriteMcp(fullPath: string, content: string): Promise<void> {
  const dir = path.dirname(fullPath);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.grimoire-tmp-${process.pid}-${crypto.randomUUID()}`);
  let published = false;
  try {
    await fsp.writeFile(tmp, content, "utf-8");
    await fsp.rename(tmp, fullPath);
    published = true;
  } finally {
    if (!published) {
      await fsp.unlink(tmp).catch(() => undefined);
    }
  }
}

export interface McpEngineOptions {
  vaultPath: string;
  allowWrite?: boolean;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

const SKIP_DIRS = new Set([".git", "node_modules", ".grimoire", ".obsidian", ".trash", "dist"]);

function resolveSafePath(vaultRoot: string, relPath: string): string {
  return resolveCanonicalVaultPath(vaultRoot, relPath);
}

function resolveCanonicalTarget(targetPath: string): string {
  const missing: string[] = [];
  let cur = path.resolve(targetPath);
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    missing.unshift(path.basename(cur));
    cur = parent;
  }
  const realBase = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  return missing.length > 0 ? path.join(realBase, ...missing) : realBase;
}

function assertNotInternalMetadata(vaultRoot: string, full: string): void {
  const lexicalRel = path.relative(vaultRoot, full).replace(/\\/g, "/");
  if (lexicalRel === ".grimoire" || lexicalRel.startsWith(".grimoire/")) {
    throw new Error("Access to internal .grimoire/ metadata is forbidden");
  }
  const realVault = fs.existsSync(vaultRoot) ? fs.realpathSync(vaultRoot) : path.resolve(vaultRoot);
  const realFull = resolveCanonicalTarget(full);
  const canonicalRel = path.relative(realVault, realFull).replace(/\\/g, "/");
  if (
    canonicalRel === ".grimoire" ||
    canonicalRel.startsWith(".grimoire/") ||
    canonicalRel.startsWith("..") ||
    path.isAbsolute(canonicalRel)
  ) {
    throw new Error("Access to internal .grimoire/ metadata is forbidden");
  }
}

async function walkMarkdownFiles(vaultRoot: string, folderPrefix = ""): Promise<string[]> {
  const root = path.resolve(vaultRoot);
  const startDir = folderPrefix ? resolveSafePath(root, folderPrefix) : root;
  if (!fs.existsSync(startDir)) return [];
  const results: string[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 12) return;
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
        results.push(path.relative(root, full).replace(/\\/g, "/"));
      }
    }
  }

  await walk(startDir, 0);
  results.sort();
  return results;
}

export const MCP_TOOLS = [
  {
    name: "list_notes",
    description: "List Markdown notes in the Grimoire vault (optionally filtered by folder).",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Optional vault-relative folder prefix" },
        limit: { type: "number", description: "Max notes to return (default 100)" },
      },
    },
  },
  {
    name: "read_note",
    description: "Read the full Markdown content of a note by its vault-relative path.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: {
        path: { type: "string", description: "Vault-relative path (e.g. Projects/roadmap.md)" },
      },
    },
  },
  {
    name: "search_notes",
    description: "Search across all Markdown notes in the vault for a text query.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Text substring to search for" },
        caseSensitive: { type: "boolean" },
        maxResults: { type: "number", description: "Max matching lines (default 50)" },
      },
    },
  },
  {
    name: "get_backlinks",
    description: "Find all notes that contain a [[wikilink]] pointing to the given note title.",
    inputSchema: {
      type: "object",
      required: ["noteTitle"],
      properties: {
        noteTitle: { type: "string", description: "Target note title (without .md)" },
      },
    },
  },
  {
    name: "get_tasks",
    description: "Extract Markdown checkbox tasks (- [ ] / - [x]) across the vault.",
    inputSchema: {
      type: "object",
      properties: {
        done: { type: "boolean", description: "Filter by completion status (omit for all)" },
        folder: { type: "string", description: "Optional folder prefix" },
        limit: { type: "number", description: "Max tasks (default 100)" },
      },
    },
  },
  {
    name: "write_note",
    description: "Create or overwrite a Markdown note in the vault (requires write access enabled).",
    inputSchema: {
      type: "object",
      required: ["path", "content"],
      properties: {
        path: { type: "string", description: "Vault-relative .md path" },
        content: { type: "string", description: "Full Markdown content" },
      },
    },
  },
  {
    name: "append_to_note",
    description: "Append Markdown text to an existing note (requires write access enabled).",
    inputSchema: {
      type: "object",
      required: ["path", "text"],
      properties: {
        path: { type: "string", description: "Vault-relative .md path" },
        text: { type: "string", description: "Markdown text to append" },
      },
    },
  },
  {
    name: "create_daily_note",
    description: "Create or append to a Daily Note (daily/YYYY-MM-DD.md) (requires write access enabled).",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD (defaults to today)" },
        append: { type: "string", description: "Optional Markdown content to append" },
      },
    },
  },
] as const;

export async function executeMcpTool(
  options: McpEngineOptions,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  const vaultRoot = path.resolve(options.vaultPath);
  const allowWrite = Boolean(options.allowWrite);

  switch (toolName) {
    case "list_notes": {
      const folder = typeof args.folder === "string" ? args.folder : "";
      const limit = Math.max(1, Math.min(1000, Number(args.limit) || 100));
      const files = await walkMarkdownFiles(vaultRoot, folder);
      return { total: files.length, notes: files.slice(0, limit) };
    }

    case "read_note": {
      const rel = String(args.path ?? "").trim();
      if (!rel) throw new Error("path is required");
      const norm = rel.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
      if (norm === ".grimoire" || norm.startsWith(".grimoire/") || norm.includes("/.grimoire/")) {
        throw new Error("Access to .grimoire internal directory is forbidden");
      }
      const full = resolveSafePath(vaultRoot, rel);
      const canonicalRoot = canonicalizeNearestExisting(vaultRoot);
      const canonicalGrimoire = path.join(canonicalRoot, ".grimoire");
      const canonicalFull = canonicalizeNearestExisting(full);
      const relFromCanonicalRoot = path.relative(canonicalRoot, canonicalFull).replace(/\\/g, "/");
      const relLower = relFromCanonicalRoot.toLowerCase();
      if (
        canonicalFull === canonicalGrimoire ||
        canonicalFull.startsWith(canonicalGrimoire + path.sep) ||
        relLower === ".grimoire" ||
        relLower.startsWith(".grimoire/") ||
        relLower.includes("/.grimoire/")
      ) {
        throw new Error("Access to .grimoire internal directory is forbidden");
      }
      const content = await fsp.readFile(full, "utf-8");
      return { path: rel, content };
    }

    case "search_notes": {
      const query = String(args.query ?? "");
      if (!query) return { matches: [] };
      const cs = Boolean(args.caseSensitive);
      const maxResults = Math.max(1, Math.min(500, Number(args.maxResults) || 50));
      const needle = cs ? query : query.toLowerCase();
      const files = await walkMarkdownFiles(vaultRoot);
      const matches: Array<{ path: string; line: number; text: string }> = [];

      for (const rel of files) {
        if (matches.length >= maxResults) break;
        const content = await fsp.readFile(path.join(vaultRoot, rel), "utf-8").catch(() => "");
        if (!(cs ? content : content.toLowerCase()).includes(needle)) continue;
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length && matches.length < maxResults; i++) {
          const hay = cs ? lines[i] : lines[i].toLowerCase();
          if (hay.includes(needle)) {
            matches.push({ path: rel, line: i + 1, text: lines[i].slice(0, 300) });
          }
        }
      }
      return { matches };
    }

    case "get_backlinks": {
      const target = String(args.noteTitle ?? "").trim().replace(/\.md$/i, "").toLowerCase();
      if (!target) return { backlinks: [] };
      const files = await walkMarkdownFiles(vaultRoot);
      const backlinks: string[] = [];
      const LINK_RE = /\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]/g;
      for (const rel of files) {
        const content = await fsp.readFile(path.join(vaultRoot, rel), "utf-8").catch(() => "");
        if (!content.includes("[[")) continue;
        LINK_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = LINK_RE.exec(content)) !== null) {
          const linked = m[1].trim().replace(/\.md$/i, "").toLowerCase();
          if (linked === target || linked.endsWith(`/${target}`)) {
            backlinks.push(rel);
            break;
          }
        }
      }
      return { backlinks };
    }

    case "get_tasks": {
      const folder = typeof args.folder === "string" ? args.folder : "";
      const filterDone = typeof args.done === "boolean" ? args.done : null;
      const limit = Math.max(1, Math.min(500, Number(args.limit) || 100));
      const files = await walkMarkdownFiles(vaultRoot, folder);
      const TASK_RE = /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/;
      const tasks: Array<{ path: string; line: number; done: boolean; text: string }> = [];

      for (const rel of files) {
        if (tasks.length >= limit) break;
        const content = await fsp.readFile(path.join(vaultRoot, rel), "utf-8").catch(() => "");
        if (!content.includes("[")) continue;
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length && tasks.length < limit; i++) {
          const m = TASK_RE.exec(lines[i]);
          if (!m) continue;
          const isDone = m[1] !== " ";
          if (filterDone !== null && isDone !== filterDone) continue;
          tasks.push({ path: rel, line: i + 1, done: isDone, text: m[2].trim() });
        }
      }
      return { tasks };
    }

    case "write_note": {
      if (!allowWrite) {
        throw new Error("Write access is disabled (MCP server is in read-only mode). Enable 'Allow Agent Writes' in Grimoire Settings.");
      }
      const rel = String(args.path ?? "").trim();
      const content = String(args.content ?? "");
      if (!rel || !rel.toLowerCase().endsWith(".md")) {
        throw new Error("path must be a vault-relative .md file");
      }
      const full = resolveSafePath(vaultRoot, rel);
      assertNotInternalMetadata(vaultRoot, full);
      await enqueueMcpWrite(full, () => atomicWriteMcp(full, content));
      return { ok: true, path: rel };
    }

    case "append_to_note": {
      if (!allowWrite) {
        throw new Error("Write access is disabled (MCP server is in read-only mode). Enable 'Allow Agent Writes' in Grimoire Settings.");
      }
      const rel = String(args.path ?? "").trim();
      const text = String(args.text ?? "");
      if (!rel || !rel.toLowerCase().endsWith(".md")) {
        throw new Error("path must be a vault-relative .md file");
      }
      const full = resolveSafePath(vaultRoot, rel);
      assertNotInternalMetadata(vaultRoot, full);
      await enqueueMcpWrite(full, async () => {
        const existing = await fsp.readFile(full, "utf-8").catch(() => "");
        const next = existing ? `${existing.trimEnd()}\n\n${text}\n` : `${text}\n`;
        await atomicWriteMcp(full, next);
      });
      return { ok: true, path: rel };
    }

    case "create_daily_note": {
      if (!allowWrite) {
        throw new Error("Write access is disabled (MCP server is in read-only mode). Enable 'Allow Agent Writes' in Grimoire Settings.");
      }
      const dateStr =
        typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date)
          ? args.date
          : localDateStr();
      const rel = `daily/${dateStr}.md`;
      const full = resolveSafePath(vaultRoot, rel);
      const append = typeof args.append === "string" && args.append.trim() ? `\n${args.append.trim()}\n` : "";
      await enqueueMcpWrite(full, async () => {
        const existing = await fsp.readFile(full, "utf-8").catch(() => `# ${dateStr}\n`);
        const next = existing.trimEnd() + "\n" + append;
        await atomicWriteMcp(full, next);
      });
      return { ok: true, path: rel };
    }

    default:
      throw new Error(`Unknown MCP tool: ${toolName}`);
  }
}

/**
 * Handle a single MCP JSON-RPC 2.0 request and return a response object
 * (or `null` for notifications that expect no reply).
 */
export async function handleMcpRequest(
  options: McpEngineOptions,
  req: JsonRpcRequest,
): Promise<JsonRpcResponse | null> {
  if (!req || typeof req !== "object") {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid JSON-RPC request" },
    };
  }
  const id = req.id ?? null;

  if (req.method === "notifications/initialized") {
    return null;
  }

  try {
    switch (req.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: {
              tools: {},
              resources: {},
            },
            serverInfo: {
              name: "grimoire-mcp",
              version: "1.0.0",
            },
          },
        };

      case "tools/list":
        return {
          jsonrpc: "2.0",
          id,
          result: { tools: MCP_TOOLS },
        };

      case "tools/call": {
        const name = String(req.params?.name ?? "");
        const toolArgs = (req.params?.arguments ?? {}) as Record<string, unknown>;
        const data = await executeMcpTool(options, name, toolArgs);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          },
        };
      }

      case "resources/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            resources: [
              { uri: "grimoire://vault/notes", name: "Vault Notes Index", mimeType: "application/json" },
              { uri: "grimoire://daily/today", name: "Today's Daily Note", mimeType: "text/markdown" },
            ],
          },
        };

      case "resources/read": {
        const uri = String(req.params?.uri ?? "");
        if (uri === "grimoire://vault/notes") {
          const files = await walkMarkdownFiles(options.vaultPath);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              contents: [{ uri, mimeType: "application/json", text: JSON.stringify(files) }],
            },
          };
        }
        if (uri === "grimoire://daily/today") {
          const today = localDateStr();
          const full = resolveSafePath(options.vaultPath, `daily/${today}.md`);
          const text = await fsp.readFile(full, "utf-8").catch(() => `# ${today}\n`);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              contents: [{ uri, mimeType: "text/markdown", text }],
            },
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Unknown resource URI: ${uri}` },
        };
      }

      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        };
    }
  } catch (err) {
    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32000,
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

/** Build an OpenAPI 3.1 schema for Grokbot / OpenAI Actions / REST agents. */
export function buildAgentOpenApiSchema(port: number) {
  const paths: Record<string, unknown> = {};
  for (const tool of MCP_TOOLS) {
    paths[`/api/v1/tools/${tool.name}`] = {
      post: {
        operationId: tool.name,
        summary: tool.description,
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: tool.inputSchema,
            },
          },
        },
        responses: {
          "200": { description: "Tool execution result" },
          "401": { description: "Unauthorized" },
          "403": { description: "Write access disabled (read-only mode)" },
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "Grimoire Local Agent Bridge API",
      version: "1.0.0",
      description: "Local loopback API for Grokbot, Claude, Antigravity, and custom agentic tools.",
    },
    servers: [{ url: `http://127.0.0.1:${port}` }],
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer" },
      },
    },
    paths,
  };
}
