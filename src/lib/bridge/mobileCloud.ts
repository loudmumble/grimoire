/**
 * Cloud sync commands for Android / iOS (Capacitor). Mirrors the desktop
 * main-process handlers in electron/ipc/cloudSync.ts.
 */

import { CapacitorHttp } from "@capacitor/core";
import { Filesystem, Directory } from "@capacitor/filesystem";

// Same root as the rest of the mobile bridge (see capacitor.ts).
const VAULT_DIR = Directory.ExternalStorage;
const LIST_SKIP_TOP = new Set([".grimoire", ".git", ".trash", "node_modules"]);
const MAX_DEPTH = 16;

/** Keep in sync with ALLOWED_HOST_SUFFIXES in electron/ipc/cloudSync.ts. */
const ALLOWED_HOST_SUFFIXES = [
  "googleapis.com", "login.microsoftonline.com", "graph.microsoft.com", "1drv.com",
  "onedrive.com", "sharepoint.com", "livefilestore.com", "microsoftpersonalcontent.com",
];

export function isAllowedSyncUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  return ALLOWED_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

function join(...parts: string[]): string {
  return parts.filter(Boolean).join("/").replace(/\/+/g, "/");
}

function checkRel(rel: string): void {
  if (!rel || rel.startsWith("/") || rel.split(/[\\/]/).some((s) => s === "..")) {
    throw new Error("Invalid vault-relative path");
  }
}

function toMs(mtime: number | string | undefined): number {
  if (typeof mtime === "number") return Math.floor(mtime);
  const t = mtime ? new Date(mtime).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}

async function list(vault: string): Promise<{ path: string; size: number; mtime: number }[]> {
  const out: { path: string; size: number; mtime: number }[] = [];
  async function walk(rel: string, depth: number) {
    if (depth > MAX_DEPTH) return;
    let files;
    try {
      ({ files } = await Filesystem.readdir({ path: join(vault, rel), directory: VAULT_DIR }));
    } catch { return; }
    for (const f of files) {
      const childRel = rel ? `${rel}/${f.name}` : f.name;
      if (f.type === "directory") {
        if (!rel && LIST_SKIP_TOP.has(f.name)) continue;
        if (f.name === ".git" || f.name === "node_modules") continue;
        await walk(childRel, depth + 1);
      } else {
        out.push({ path: childRel, size: f.size ?? 0, mtime: toMs(f.mtime) });
      }
    }
  }
  await walk("", 0);
  return out;
}

async function stat(vault: string, rel: string): Promise<{ size: number; mtime: number } | null> {
  checkRel(rel);
  try {
    const s = await Filesystem.stat({ path: join(vault, rel), directory: VAULT_DIR });
    if (s.type === "directory") return null;
    return { size: s.size ?? 0, mtime: toMs(s.mtime) };
  } catch {
    return null;
  }
}

async function read(vault: string, rel: string): Promise<string> {
  checkRel(rel);
  const r = await Filesystem.readFile({ path: join(vault, rel), directory: VAULT_DIR });
  if (typeof r.data === "string") return r.data; // base64 on native
  const buf = new Uint8Array(await r.data.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function write(vault: string, rel: string, base64: string): Promise<{ size: number; mtime: number } | null> {
  checkRel(rel);
  const full = join(vault, rel);
  const dir = full.slice(0, full.lastIndexOf("/"));
  // Write beside the target first so a crash mid-write never truncates the note.
  const tmp = join(dir, `.grimoire-tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await Filesystem.writeFile({ path: tmp, data: base64, directory: VAULT_DIR, recursive: true });
  try {
    await Filesystem.deleteFile({ path: full, directory: VAULT_DIR });
  } catch { /* new file */ }
  await Filesystem.rename({ from: tmp, to: full, directory: VAULT_DIR, toDirectory: VAULT_DIR });
  return stat(vault, rel);
}

/** Mobile has no OS trash: park the file under .grimoire/cloud-trash/<stamp>/. */
async function trash(vault: string, rel: string): Promise<void> {
  checkRel(rel);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = join(vault, ".grimoire/cloud-trash", stamp, rel);
  await Filesystem.mkdir({ path: dest.slice(0, dest.lastIndexOf("/")), directory: VAULT_DIR, recursive: true }).catch(() => { /* already exists */ });
  await Filesystem.rename({ from: join(vault, rel), to: dest, directory: VAULT_DIR, toDirectory: VAULT_DIR });
}

interface HttpArgs {
  method: string;
  url: string;
  headers?: Record<string, string>;
  bodyBase64?: string;
  bodyText?: string;
}

function lowerHeaders(h: Record<string, string> | Headers): Record<string, string> {
  const out: Record<string, string> = {};
  if (h instanceof Headers) h.forEach((v, k) => { out[k.toLowerCase()] = v; });
  else for (const [k, v] of Object.entries(h ?? {})) out[k.toLowerCase()] = String(v);
  return out;
}

/**
 * Requests without a binary body go through the native HTTP stack
 * (CapacitorHttp): no CORS, which Microsoft's token endpoint requires for
 * public clients. Binary uploads use the WebView's fetch, which Drive and
 * Graph allow cross-origin.
 */
async function http(a: HttpArgs): Promise<{ status: number; headers: Record<string, string>; bodyBase64: string }> {
  if (!isAllowedSyncUrl(a.url)) throw new Error(`Cloud sync can't reach ${a.url.split("/")[2] ?? a.url}`);
  if (a.bodyBase64 === undefined) {
    const res = await CapacitorHttp.request({
      method: a.method,
      url: a.url,
      headers: a.headers ?? {},
      data: a.bodyText,
      responseType: "arraybuffer",
    });
    const data = res.data as unknown;
    const bodyBase64 = typeof data === "string"
      ? data
      : btoa(unescape(encodeURIComponent(data == null ? "" : JSON.stringify(data))));
    return { status: res.status, headers: lowerHeaders(res.headers), bodyBase64 };
  }
  const bin = atob(a.bodyBase64);
  const body = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) body[i] = bin.charCodeAt(i);
  const res = await fetch(a.url, { method: a.method, headers: a.headers, body });
  const buf = new Uint8Array(await res.arrayBuffer());
  let out = "";
  for (let i = 0; i < buf.length; i += 0x8000) out += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { status: res.status, headers: lowerHeaders(res.headers), bodyBase64: btoa(out) };
}

export async function mobileCloudCommand(cmd: string, a: Record<string, unknown>): Promise<unknown> {
  const vault = a.vault as string;
  switch (cmd) {
    case "cloud:fs-list": return list(vault);
    case "cloud:fs-stat": return stat(vault, a.path as string);
    case "cloud:fs-read": return read(vault, a.path as string);
    case "cloud:fs-write": return write(vault, a.path as string, a.base64 as string);
    case "cloud:fs-trash": return trash(vault, a.path as string);
    case "cloud:http": return http(a as unknown as HttpArgs);
    case "icloud:info": return { path: null, vaultInICloud: false, platform: "mobile" };
    case "icloud:download": return { requested: false, evicted: 0 };
    default: throw new Error(`Unknown cloud command ${cmd}`);
  }
}
