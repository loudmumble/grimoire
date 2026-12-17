/**
 * Cloud sync — main-process side (desktop).
 *
 * The sync engine itself runs in the renderer (shared with Android/iOS); this
 * module gives it:
 *   - raw-bytes vault file access (list/stat/read/write/trash), confined to an
 *     opened vault by the same resolver the vault commands use;
 *   - an HTTPS proxy restricted to the Google / Microsoft API hosts, so OAuth
 *     and REST calls run without browser CORS limits and can't be pointed at
 *     arbitrary hosts by script in a note preview;
 *   - iCloud Drive helpers: locate the iCloud Drive folder, and ask macOS to
 *     download files iCloud has evicted ("Optimize Mac Storage").
 */

import { ipcMain } from "electron";
import { execFile } from "child_process";
import * as fs from "fs";
import * as fsp from "fs/promises";
import * as os from "os";
import * as path from "path";
import { allowParentDir, assertAllowedVault } from "./pathRegistry";
import { atomicWrite, resolve as resolveInVault } from "./vault";
import { captureSnapshot, moveToTrash } from "./history";

const LIST_SKIP_TOP = new Set([".grimoire", ".git", ".trash", "node_modules"]);
const MAX_LIST = 200_000;
const MAX_HTTP_BYTES = 512 * 1024 * 1024;

/** Hosts the sync proxy may reach. Suffix match on a dot boundary, https only. */
const ALLOWED_HOST_SUFFIXES = [
  "googleapis.com",                 // Drive API, uploads, OAuth token/device endpoints
  "login.microsoftonline.com",      // Microsoft identity platform
  "graph.microsoft.com",            // Microsoft Graph
  "1drv.com",                       // OneDrive personal download/upload hosts
  "onedrive.com",
  "sharepoint.com",                 // OneDrive for Business
  "livefilestore.com",
  "microsoftpersonalcontent.com",
];

export function isAllowedSyncUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  return ALLOWED_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

interface HttpArgs {
  method: string;
  url: string;
  headers?: Record<string, string>;
  bodyBase64?: string;
  bodyText?: string;
}

async function proxyFetch(args: HttpArgs): Promise<{ status: number; headers: Record<string, string>; bodyBase64: string }> {
  const method = String(args.method || "GET").toUpperCase();
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) throw new Error("Method not allowed");
  let url = args.url;
  let headers: Record<string, string> = { ...(args.headers ?? {}) };
  const body = args.bodyBase64 !== undefined
    ? Buffer.from(args.bodyBase64, "base64")
    : args.bodyText;
  for (let hop = 0; hop < 5; hop++) {
    if (!isAllowedSyncUrl(url)) throw new Error(`Cloud sync can't reach ${new URL(url).hostname}`);
    const res = await fetch(url, { method, headers, body: method === "GET" ? undefined : body, redirect: "manual" });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      const next = new URL(res.headers.get("location")!, url).toString();
      // Never forward the bearer token to another host.
      if (new URL(next).host !== new URL(url).host) {
        headers = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== "authorization"));
      }
      url = next;
      continue;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_HTTP_BYTES) throw new Error("Response too large");
    const outHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => { outHeaders[k.toLowerCase()] = v; });
    return { status: res.status, headers: outHeaders, bodyBase64: buf.toString("base64") };
  }
  throw new Error("Too many redirects");
}

async function listFiles(vault: string): Promise<{ path: string; size: number; mtime: number }[]> {
  assertAllowedVault(vault);
  const out: { path: string; size: number; mtime: number }[] = [];
  async function walk(dir: string, rel: string) {
    let entries: fs.Dirent[];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= MAX_LIST) return;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!rel && LIST_SKIP_TOP.has(e.name)) continue;
        if (e.name === ".git" || e.name === "node_modules") continue;
        await walk(path.join(dir, e.name), childRel);
      } else if (e.isFile()) {
        try {
          const st = await fsp.stat(path.join(dir, e.name));
          out.push({ path: childRel, size: st.size, mtime: Math.floor(st.mtimeMs) });
        } catch { /* vanished */ }
      }
      // Symlinks are skipped: syncing them would follow links out of the vault.
    }
  }
  await walk(fs.realpathSync(vault), "");
  return out;
}

async function statFile(vault: string, rel: string): Promise<{ size: number; mtime: number } | null> {
  const full = resolveInVault(vault, rel);
  try {
    const st = await fsp.stat(full);
    return st.isFile() ? { size: st.size, mtime: Math.floor(st.mtimeMs) } : null;
  } catch {
    return null;
  }
}

// ─── iCloud Drive ───────────────────────────────────────────────────────────

export function iCloudDrivePath(): string | null {
  const home = os.homedir();
  const candidates = process.platform === "darwin"
    ? [path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs")]
    : process.platform === "win32"
      ? [path.join(home, "iCloudDrive"), path.join(home, "iCloud Drive")]
      : [];
  for (const c of candidates) {
    try { if (fs.statSync(c).isDirectory()) return c; } catch { /* not there */ }
  }
  return null;
}

export function isInICloudDrive(p: string): boolean {
  const root = iCloudDrivePath();
  if (!root || !p) return false;
  const a = path.resolve(p).toLowerCase();
  const r = path.resolve(root).toLowerCase();
  return a === r || a.startsWith(r + path.sep);
}

/** Count evicted placeholders (".Name.md.icloud") under a folder. */
async function countEvicted(dir: string, depth = 0): Promise<number> {
  if (depth > 12) return 0;
  let n = 0;
  let entries: fs.Dirent[];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    if (e.isDirectory() && e.name !== ".git" && e.name !== "node_modules") n += await countEvicted(path.join(dir, e.name), depth + 1);
    else if (e.isFile() && e.name.startsWith(".") && e.name.endsWith(".icloud")) n++;
  }
  return n;
}

export function registerCloudSyncHandlers(): void {
  ipcMain.handle("cloud:fs-list", (_e, a: { vault: string }) => listFiles(a.vault));
  ipcMain.handle("cloud:fs-stat", (_e, a: { vault: string; path: string }) => statFile(a.vault, a.path));
  ipcMain.handle("cloud:fs-read", async (_e, a: { vault: string; path: string }) => {
    const data = await fsp.readFile(resolveInVault(a.vault, a.path));
    return data.toString("base64");
  });
  ipcMain.handle("cloud:fs-write", async (_e, a: { vault: string; path: string; base64: string }) => {
    const full = resolveInVault(a.vault, a.path);
    const data = Buffer.from(a.base64, "base64");
    // A download replacing a note: keep the old text in File Recovery first.
    if (a.path.toLowerCase().endsWith(".md")) {
      try {
        const existing = await fsp.readFile(full, "utf-8");
        if (existing !== data.toString("utf-8")) await captureSnapshot(a.vault, a.path, existing, { minIntervalMs: 0 });
      } catch { /* new file */ }
    }
    await atomicWrite(full, data);
    return statFile(a.vault, a.path);
  });
  ipcMain.handle("cloud:fs-trash", async (_e, a: { vault: string; path: string }) => {
    assertAllowedVault(a.vault);
    resolveInVault(a.vault, a.path); // containment check
    await moveToTrash(a.vault, a.path);
  });
  ipcMain.handle("cloud:http", (_e, a: HttpArgs) => proxyFetch(a));

  ipcMain.handle("icloud:info", (_e, a?: { vault?: string }) => ({
    path: iCloudDrivePath(),
    vaultInICloud: a?.vault ? isInICloudDrive(a.vault) : false,
    platform: process.platform,
  }));

  // "Create vault in iCloud Drive": make iCloud Drive/Grimoire and allow it as
  // a parent for vault:create (which otherwise only accepts dialog-picked dirs).
  ipcMain.handle("icloud:prepare-parent", async () => {
    const root = iCloudDrivePath();
    if (!root) throw new Error("iCloud Drive isn't set up on this computer");
    const parent = path.join(root, "Grimoire");
    await fsp.mkdir(parent, { recursive: true });
    allowParentDir(parent);
    return parent;
  });

  // Ask iCloud to materialise evicted files so the vault index sees them.
  ipcMain.handle("icloud:download", async (_e, a: { vault: string }) => {
    assertAllowedVault(a.vault);
    if (process.platform !== "darwin" || !isInICloudDrive(a.vault)) return { requested: false, evicted: 0 };
    const evicted = await countEvicted(a.vault);
    if (evicted === 0) return { requested: false, evicted };
    await new Promise<void>((res) => {
      execFile("/usr/bin/brctl", ["download", a.vault], { timeout: 60_000 }, () => res());
    });
    return { requested: true, evicted };
  });
}
