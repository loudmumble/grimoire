/**
 * Local loopback HTTP Webhook & Note Ingestion Server (Plaud Route B:
 * Official Zapier / Make / n8n / self-hosted `applaud` bridge) plus
 * file-based JSON inbox importer.
 *
 * Security invariants:
 *   - Strictly binds to `127.0.0.1` (never 0.0.0.0)
 *   - Requires `Authorization: Bearer <token>` checked via `crypto.timingSafeEqual`
 *   - Enforces a 2 MiB body limit (HTTP 413)
 *   - Canonical vault path containment on every write (no traversal outside vault)
 */

import http from "http";
import crypto from "crypto";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { BrowserWindow, ipcMain } from "electron";
import { assertAllowedVault } from "./pathRegistry";
import { isAllowedLoopbackHost, resolveCanonicalVaultPath } from "./urlGuard";
import { enqueueFileWrite } from "./fileWriteLock";
import {
  normalizeInboundPayload,
  buildDailyAppendBlock,
  appendBlockToDailyNote,
  type NormalizedInboundPayload,
} from "./automationPayloads";

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const USER_NOTES_MARKER = "<!-- grimoire-user-notes -->";

export interface WebhookActivityEvent {
  connector: "webhook" | "plaud";
  status: "ok" | "error";
  summary: string;
  vaultPath: string;
  notePath?: string;
}

export interface WebhookServerConfig {
  vaultPath: string;
  port: number;
  bearerToken: string;
  defaultPlaudFolder?: string;
  onActivity?: (ev: WebhookActivityEvent) => void;
}

export interface WebhookServerHandle {
  server: http.Server;
  port: number;
  close: () => Promise<void>;
}

function safeCompareToken(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf-8");
  const b = Buffer.from(expected, "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sanitizeFilename(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, " ") // eslint-disable-line no-control-regex
    .replace(/\.\.+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 110);
  return cleaned || fallback;
}

function sanitizeFolder(raw: string | undefined, fallback: string): string {
  const src = (raw ?? "").trim() || fallback;
  const parts = src
    .replace(/\\/g, "/")
    .split("/")
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== "." && p !== "..");
  return parts.join("/") || fallback;
}

function escapeYaml(val: string): string {
  if (/[:#[\]{},&*?|>!'"%@`\n\r]/.test(val) || val.startsWith(" ") || val.endsWith(" ")) {
    return JSON.stringify(val);
  }
  return val;
}

function resolveContainedPath(vaultRoot: string, relPath: string): string {
  return resolveCanonicalVaultPath(vaultRoot, relPath);
}

/**
 * Find an existing note in `targetDir` whose frontmatter declares the given
 * `external_id`, enabling idempotent re-sync without duplicates.
 */
async function findExistingByExternalId(targetDir: string, externalId: string): Promise<string | null> {
  try {
    const entries = await fsp.readdir(targetDir, { withFileTypes: true });
    const needle = `external_id: ${escapeYaml(externalId)}`;
    const altNeedle = `external_id: ${externalId}`;
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".md")) continue;
      const full = path.join(targetDir, e.name);
      try {
        const fh = await fsp.open(full, "r");
        const buf = Buffer.alloc(1024);
        const { bytesRead } = await fh.read(buf, 0, 1024, 0);
        await fh.close();
        const head = buf.toString("utf-8", 0, bytesRead);
        if (head.includes(needle) || head.includes(altNeedle)) return full;
      } catch {
        // skip unreadable file
      }
    }
  } catch {
    // directory does not exist yet
  }
  return null;
}

export interface IngestPayload {
  id?: string;
  title?: string;
  source?: string;
  folder?: string;
  createdAt?: string;
  tags?: string[];
  speakers?: string[];
  durationSeconds?: number;
  summary?: string;
  highlights?: string[];
  transcript?: string;
  content?: string;
}

export async function writeIngestedPayload(
  vaultPath: string,
  payload: IngestPayload,
  defaultSource: string,
  defaultFolder: string,
): Promise<{ relativePath: string; created: boolean }> {
  const source = (payload.source || defaultSource).trim() || defaultSource;
  const folder = sanitizeFolder(payload.folder, defaultFolder);
  const createdAt = payload.createdAt || new Date().toISOString();
  const datePrefix = createdAt.slice(0, 10);
  const rawTitle = (payload.title || "").trim() || `${source} ${datePrefix}`;
  const externalId = (payload.id || "").trim() || `${source}-${crypto.createHash("sha256").update(rawTitle + (payload.transcript || payload.content || "")).digest("hex").slice(0, 16)}`;

  const targetDir = resolveContainedPath(vaultPath, folder);
  await fsp.mkdir(targetDir, { recursive: true });

  const existingFull = await findExistingByExternalId(targetDir, externalId);
  let existingContent: string | undefined;
  let fullPath: string;
  if (existingFull) {
    fullPath = existingFull;
    existingContent = await fsp.readFile(existingFull, "utf-8").catch(() => undefined);
  } else {
    const safeTitle = sanitizeFilename(rawTitle, `${source}-${datePrefix}`);
    fullPath = resolveContainedPath(vaultPath, `${folder}/${datePrefix} - ${safeTitle}.md`);
    if (fs.existsSync(fullPath)) {
      existingContent = await fsp.readFile(fullPath, "utf-8").catch(() => undefined);
    }
  }

  const tags = Array.from(
    new Set([source.toLowerCase(), ...(Array.isArray(payload.tags) ? payload.tags : [])].map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean)),
  );

  const fm: string[] = [
    "---",
    `title: ${escapeYaml(rawTitle)}`,
    `source: ${escapeYaml(source)}`,
    `external_id: ${escapeYaml(externalId)}`,
    `created: ${escapeYaml(createdAt)}`,
    `tags: [${tags.map(escapeYaml).join(", ")}]`,
  ];
  if (Array.isArray(payload.speakers) && payload.speakers.length > 0) {
    fm.push(`speakers: [${payload.speakers.map((s) => escapeYaml(String(s))).join(", ")}]`);
  }
  if (typeof payload.durationSeconds === "number" && payload.durationSeconds > 0) {
    fm.push(`duration_seconds: ${Math.round(payload.durationSeconds)}`);
  }
  fm.push("---", "");

  const body: string[] = [`# ${rawTitle}`, ""];
  if (payload.summary?.trim()) body.push("## Summary", "", payload.summary.trim(), "");
  if (Array.isArray(payload.highlights) && payload.highlights.length > 0) {
    body.push("## Highlights", "");
    for (const h of payload.highlights) {
      if (String(h).trim()) body.push(`- ${String(h).trim()}`);
    }
    body.push("");
  }
  if (payload.content?.trim()) body.push(payload.content.trim(), "");
  if (payload.transcript?.trim()) {
    body.push("## Transcript", "", payload.transcript.trim(), "");
  } else if (existingContent) {
    const markerIdx = existingContent.indexOf(USER_NOTES_MARKER);
    const beforeMarker = markerIdx !== -1 ? existingContent.slice(0, markerIdx) : existingContent;
    const txMatch = beforeMarker.match(/## Transcript\r?\n\r?\n([\s\S]*?)$/);
    if (txMatch?.[1]?.trim()) {
      body.push("## Transcript", "", txMatch[1].trim(), "");
    }
  }

  let userNotesTail = "";
  if (existingContent) {
    const idx = existingContent.indexOf(USER_NOTES_MARKER);
    if (idx !== -1) userNotesTail = existingContent.slice(idx);
  }
  if (userNotesTail) {
    body.push(userNotesTail.trimEnd(), "");
  } else {
    body.push(USER_NOTES_MARKER, "", "## Notes", "", "");
  }

  const tmpPath = path.join(path.dirname(fullPath), `.grimoire-tmp-${process.pid}-${crypto.randomUUID()}`);
  await fsp.writeFile(tmpPath, fm.join("\n") + body.join("\n"), "utf-8");
  await fsp.rename(tmpPath, fullPath);

  const relativePath = path.relative(path.resolve(vaultPath), fullPath).replace(/\\/g, "/");
  return { relativePath, created: !existingFull && !existingContent };
}

class MalformedInboxInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MalformedInboxInputError";
  }
}

function localDateIso(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Append a task, quick capture, or clipped entry to `daily/YYYY-MM-DD.md`
 * (creating the daily note if it does not exist yet). Serialized per file
 * with editor `write_file` saves and idempotent when `payload.id` is provided.
 */
export async function writeDailyAppendPayload(
  vaultPath: string,
  payload: NormalizedInboundPayload,
  defaultSource = "webhook",
): Promise<{ relativePath: string; created: boolean; skipped: boolean }> {
  const dateStr = payload.date && /^\d{4}-\d{2}-\d{2}$/.test(payload.date)
    ? payload.date
    : localDateIso();
  const relPath = `daily/${dateStr}.md`;
  const fullPath = resolveContainedPath(vaultPath, relPath);

  return enqueueFileWrite(fullPath, async () => {
    await fsp.mkdir(path.dirname(fullPath), { recursive: true });
    let existed = true;
    let existing = "";
    try {
      existing = await fsp.readFile(fullPath, "utf-8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        existed = false;
        existing = "";
      } else {
        throw err;
      }
    }
    const { heading, block, dedupeMarker } = buildDailyAppendBlock(payload, defaultSource);
    if (!block) {
      throw new MalformedInboxInputError("Daily append payload requires title, content, summary, or tasks");
    }
    const { content, skipped } = appendBlockToDailyNote(existing, dateStr, heading, block, dedupeMarker);
    if (!skipped) {
      const tmpPath = path.join(path.dirname(fullPath), `.grimoire-tmp-${process.pid}-${crypto.randomUUID()}`);
      await fsp.writeFile(tmpPath, content, "utf-8");
      await fsp.rename(tmpPath, fullPath);
    }
    return { relativePath: relPath, created: !existed && !skipped, skipped };
  });
}

async function dispatchInboundObject(
  vaultPath: string,
  raw: Record<string, unknown>,
  defaultSource: string,
  defaultFolder: string,
  forceDaily = false,
): Promise<{ relativePath: string; created: boolean; skipped?: boolean; kind: "daily" | "note" }> {
  const normalized = normalizeInboundPayload(raw);
  if (forceDaily || normalized.action === "daily" || normalized.action === "task") {
    const effective: NormalizedInboundPayload = forceDaily && normalized.action === "note"
      ? { ...normalized, action: normalized.tasks?.length ? "task" : "daily" }
      : normalized;
    const res = await writeDailyAppendPayload(vaultPath, effective, defaultSource);
    return { ...res, kind: "daily" };
  }
  let noteContent = normalized.content;
  if (normalized.url) {
    if (!noteContent) {
      noteContent = `Source: ${normalized.url}`;
    } else if (!noteContent.includes(normalized.url)) {
      noteContent = `Source: ${normalized.url}\n\n${noteContent}`;
    }
  }
  const ingestPayload: IngestPayload = {
    id: normalized.id,
    title: normalized.title,
    source: normalized.source,
    folder: normalized.folder,
    createdAt: normalized.createdAt,
    tags: normalized.tags,
    speakers: normalized.speakers,
    durationSeconds: normalized.durationSeconds,
    summary: normalized.summary,
    highlights: normalized.highlights,
    transcript: normalized.transcript,
    content: noteContent,
  };
  const res = await writeIngestedPayload(vaultPath, ingestPayload, defaultSource, defaultFolder);
  return { ...res, kind: "note" };
}

/**
 * Universal zero-tunnel drop-inbox scanner (e.g. Zapier / Make / n8n / Apple
 * Shortcuts -> Google Drive / OneDrive / Dropbox -> `inbox/incoming/`).
 * Supports both `.json` payloads (notes, Plaud transcripts, daily/task appends)
 * and plain `.txt` drops. Processed files archive to `.processed/`; malformed
 * inputs quarantine to `.failed/`, while transient write/destination errors
 * remain pending in the inbox for retry on a subsequent scan.
 */
export async function scanIncomingInbox(
  vaultPath: string,
  inboxFolder = "inbox/incoming",
  defaultTargetFolder = "Inbox",
  defaultSource = "inbox",
): Promise<{ processed: number; failed: number; malformed: number; notes: string[] }> {
  const inboxRel = sanitizeFolder(inboxFolder, "inbox/incoming");
  const targetRel = sanitizeFolder(defaultTargetFolder, "Inbox");
  const inboxDir = resolveContainedPath(vaultPath, inboxRel);
  if (!fs.existsSync(inboxDir)) return { processed: 0, failed: 0, malformed: 0, notes: [] };

  const entries = await fsp.readdir(inboxDir, { withFileTypes: true });
  const notes: string[] = [];
  let failed = 0;
  let malformed = 0;

  const archiveTo = async (full: string, name: string, bucket: ".processed" | ".failed") => {
    const dir = path.join(inboxDir, bucket);
    await fsp.mkdir(dir, { recursive: true });
    let dest = path.join(dir, name);
    if (fs.existsSync(dest)) {
      const ext = path.extname(name);
      const stem = path.basename(name, ext);
      dest = path.join(dir, `${stem}-${Date.now()}${ext}`);
    }
    await fsp.rename(full, dest);
  };

  for (const e of entries) {
    if (!e.isFile() || e.name.startsWith(".")) continue;
    const lower = e.name.toLowerCase();
    const isJson = lower.endsWith(".json");
    const isText = lower.endsWith(".txt");
    if (!isJson && !isText) continue;

    const full = path.join(inboxDir, e.name);
    try {
      const raw = await fsp.readFile(full, "utf-8");
      if (isJson) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw) as unknown;
        } catch (parseErr) {
          throw new MalformedInboxInputError(
            `Invalid JSON in ${e.name}: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
          );
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new MalformedInboxInputError("JSON inbox file must contain an object");
        }
        const res = await dispatchInboundObject(
          vaultPath,
          parsed as Record<string, unknown>,
          defaultSource,
          targetRel,
        );
        if (!res.skipped) notes.push(res.relativePath);
      } else {
        const title = e.name.replace(/\.txt$/i, "").trim() || `Captured ${localDateIso()}`;
        const res = await writeIngestedPayload(
          vaultPath,
          { title, content: raw.trim(), source: defaultSource },
          defaultSource,
          targetRel,
        );
        notes.push(res.relativePath);
      }
      await archiveTo(full, e.name, ".processed");
    } catch (err) {
      failed++;
      if (err instanceof MalformedInboxInputError) {
        malformed++;
        console.warn(`[connectors] Quarantining malformed inbox file ${e.name}:`, err);
        await archiveTo(full, e.name, ".failed").catch(() => { /* best-effort */ });
      } else {
        console.warn(`[connectors] Failed to process inbox file ${e.name} (leaving pending for retry):`, err);
      }
    }
  }
  return { processed: notes.length, failed, malformed, notes };
}

function readJsonBody(req: http.IncomingMessage): Promise<{ status: number; data?: unknown; error?: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;

    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        aborted = true;
        req.pause();
        resolve({ status: 413, error: "Payload too large (max 2 MiB)" });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString("utf-8").trim();
        const data = raw ? JSON.parse(raw) : {};
        resolve({ status: 200, data });
      } catch {
        resolve({ status: 400, error: "Invalid JSON payload" });
      }
    });
    req.on("error", () => {
      if (!aborted) resolve({ status: 400, error: "Request stream error" });
    });
  });
}

function sendJson(res: http.ServerResponse, status: number, body: Record<string, unknown>) {
  const closeAfter = status === 413;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(closeAfter ? { Connection: "close" } : {}),
  });
  res.end(JSON.stringify(body), () => {
    if (closeAfter) {
      res.socket?.destroy();
    }
  });
}

/**
 * Pure factory to start the loopback webhook server (exported for automated
 * integration evals as well as Electron main process use).
 */
export function createWebhookServer(config: WebhookServerConfig): Promise<WebhookServerHandle> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      if (!isAllowedLoopbackHost(req.headers.host)) {
        sendJson(res, 403, { ok: false, error: "Forbidden Host header" });
        return;
      }

      const auth = req.headers.authorization ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!token || !config.bearerToken || !safeCompareToken(token, config.bearerToken)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }

      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        sendJson(res, 400, { ok: false, error: "Malformed request URL" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/v1/health") {
        sendJson(res, 200, { ok: true, service: "grimoire-webhook" });
        return;
      }

      if (
        req.method === "POST" &&
        (url.pathname === "/api/v1/ingest/plaud" ||
          url.pathname === "/api/v1/ingest/note" ||
          url.pathname === "/api/v1/ingest/daily")
      ) {
        const parsed = await readJsonBody(req);
        if (parsed.status !== 200) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        if (!parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
          sendJson(res, 400, { ok: false, error: "JSON body must be an object" });
          return;
        }
        try {
          const isPlaud = url.pathname === "/api/v1/ingest/plaud";
          const isDaily = url.pathname === "/api/v1/ingest/daily";
          const result = await dispatchInboundObject(
            config.vaultPath,
            parsed.data as Record<string, unknown>,
            isPlaud ? "plaud" : "webhook",
            isPlaud ? (config.defaultPlaudFolder || "Plaud") : "Inbox",
            isDaily,
          );
          const verb = result.skipped ? "skipped duplicate" : result.created ? "created" : "updated";
          config.onActivity?.({
            connector: isPlaud ? "plaud" : "webhook",
            status: "ok",
            summary: `Webhook ${verb} ${result.relativePath}`,
            vaultPath: config.vaultPath,
            notePath: result.relativePath,
          });
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = err instanceof MalformedInboxInputError ? 400 : 500;
          config.onActivity?.({
            connector: "webhook",
            status: "error",
            summary: `Webhook ingest failed: ${msg}`,
            vaultPath: config.vaultPath,
          });
          sendJson(res, status, { ok: false, error: msg });
        }
        return;
      }

      sendJson(res, 404, { ok: false, error: "Not found" });
    });

    server.on("error", reject);
    server.listen(config.port, "127.0.0.1", () => {
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : config.port;
      resolve({
        server,
        port: boundPort,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

// ─── Electron IPC lifecycle ───────────────────────────────────────────────────

let activeHandle: WebhookServerHandle | null = null;
let activeOwnerId: number | null = null;
let webhookLifecycleGen = 0;
let webhookLifecycleChain: Promise<unknown> = Promise.resolve();

function isWebContentsAlive(id: number): boolean {
  return BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.webContents.id === id);
}

function serializeWebhookLifecycle<T>(fn: () => Promise<T>): Promise<T> {
  const next = webhookLifecycleChain.then(fn, fn);
  webhookLifecycleChain = next.catch(() => { /* keep chain alive */ });
  return next;
}

async function closeActiveWebhook(preserveOwner = false): Promise<void> {
  if (activeHandle) {
    const h = activeHandle;
    activeHandle = null;
    if (!preserveOwner) activeOwnerId = null;
    await h.close();
  } else if (!preserveOwner) {
    activeOwnerId = null;
  }
}

export async function cleanupWebhookServer(): Promise<void> {
  const gen = ++webhookLifecycleGen;
  await serializeWebhookLifecycle(async () => {
    if (gen !== webhookLifecycleGen) return;
    await closeActiveWebhook(false);
  });
}

function broadcastWebhookActivity(ev: WebhookActivityEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send("connector:activity", ev);
    }
  }
}

export function registerWebhookHandlers() {
  ipcMain.handle("webhook:start", async (event, args: {
    vault: string;
    port: number;
    bearerToken: string;
    defaultPlaudFolder?: string;
  }) => {
    assertAllowedVault(args.vault);
    if (!args.bearerToken || args.bearerToken.length < 16) {
      throw new Error("Webhook bearer token must be at least 16 characters");
    }
    const senderId = event.sender.id;
    const port = Math.max(1024, Math.min(65535, Number(args.port) || 27125));

    return serializeWebhookLifecycle(async () => {
      if (event.sender.isDestroyed()) {
        return { running: Boolean(activeHandle), port: activeHandle?.port ?? null, host: "127.0.0.1" };
      }
      // Reject attempts by another window to replace a live window's webhook listener.
      if (activeOwnerId !== null && activeOwnerId !== senderId && isWebContentsAlive(activeOwnerId)) {
        throw new Error("Webhook server is already owned by another open Grimoire window.");
      }

      const gen = ++webhookLifecycleGen;
      activeOwnerId = senderId;
      try {
        await closeActiveWebhook(true);
        if (gen !== webhookLifecycleGen || event.sender.isDestroyed()) {
          if (activeOwnerId === senderId && !activeHandle) activeOwnerId = null;
          return { running: Boolean(activeHandle), port: activeHandle?.port ?? null, host: "127.0.0.1" };
        }
        const handle = await createWebhookServer({
          vaultPath: args.vault,
          port,
          bearerToken: args.bearerToken,
          defaultPlaudFolder: args.defaultPlaudFolder || "Plaud",
          onActivity: broadcastWebhookActivity,
        });
        if (gen !== webhookLifecycleGen || event.sender.isDestroyed()) {
          await handle.close();
          if (activeOwnerId === senderId && !activeHandle) activeOwnerId = null;
          return { running: Boolean(activeHandle), port: activeHandle?.port ?? null, host: "127.0.0.1" };
        }
        activeHandle = handle;
        activeOwnerId = senderId;
        event.sender.once("destroyed", () => {
          if (activeOwnerId === senderId) {
            void cleanupWebhookServer();
          }
        });
        return { running: true, port: activeHandle.port, host: "127.0.0.1" };
      } catch (err) {
        if (activeOwnerId === senderId && !activeHandle) activeOwnerId = null;
        throw err;
      }
    });
  });

  ipcMain.handle("webhook:stop", async (event) => {
    const senderId = event.sender.id;
    return serializeWebhookLifecycle(async () => {
      if (activeOwnerId !== null && activeOwnerId !== senderId && isWebContentsAlive(activeOwnerId)) {
        return { running: Boolean(activeHandle) };
      }
      const gen = ++webhookLifecycleGen;
      if (gen !== webhookLifecycleGen) return { running: Boolean(activeHandle) };
      await closeActiveWebhook(false);
      return { running: false };
    });
  });

  ipcMain.handle("webhook:status", async () => {
    return {
      running: Boolean(activeHandle),
      port: activeHandle?.port ?? null,
      host: "127.0.0.1",
    };
  });

  ipcMain.handle("webhook:generate-token", async () => {
    return crypto.randomBytes(24).toString("hex");
  });

  // File-based JSON inbox scanner (e.g., Zapier -> Google Drive/Syncthing -> inbox/plaud/*.json)
  ipcMain.handle("connectors:scan-plaud-inbox", async (_event, args: {
    vault: string;
    inboxFolder?: string;
    targetFolder?: string;
  }) => {
    assertAllowedVault(args.vault);
    const res = await scanIncomingInbox(
      args.vault,
      args.inboxFolder || "inbox/plaud",
      args.targetFolder || "Plaud",
      "plaud",
    );
    return { processed: res.processed, notes: res.notes };
  });

  // Universal zero-tunnel drop-inbox scanner (JSON + plain text drops for Zapier, Make, n8n, Shortcuts)
  ipcMain.handle("connectors:scan-incoming-inbox", async (_event, args: {
    vault: string;
    inboxFolder?: string;
    targetFolder?: string;
  }) => {
    assertAllowedVault(args.vault);
    return scanIncomingInbox(
      args.vault,
      args.inboxFolder || "inbox/incoming",
      args.targetFolder || "Inbox",
      "zapier",
    );
  });

  // One-click OOB folder creation so synced cloud drives (Google Drive / OneDrive / Dropbox) see the inbox immediately
  ipcMain.handle("connectors:ensure-inbox-folders", async (_event, args: {
    vault: string;
    folders: string[];
  }) => {
    assertAllowedVault(args.vault);
    const created: string[] = [];
    for (const rawFolder of args.folders ?? []) {
      const clean = sanitizeFolder(rawFolder, "");
      if (!clean) continue;
      const dir = resolveContainedPath(args.vault, clean);
      await fsp.mkdir(dir, { recursive: true });
      created.push(clean);
    }
    return { created };
  });
}
