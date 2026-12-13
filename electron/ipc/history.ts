/**
 * Vault-local File Recovery Snapshots (`.grimoire/history/`) & Soft-Delete Trash (`.trash/`).
 *
 * Security invariants:
 *   - Every vault and relative path is validated via `assertAllowedVault` and
 *     `resolveCanonicalVaultPath` (no traversal or symlink escape).
 *   - Snapshot IDs and trash IDs are strictly validated filenames (no path separators).
 */

import crypto from "crypto";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { ipcMain } from "electron";
import { assertAllowedVault } from "./pathRegistry";
import { resolveCanonicalVaultPath } from "./urlGuard";

export interface SnapshotEntry {
  id: string;
  timestamp: number;
  size: number;
}

export interface TrashEntry {
  id: string;
  originalPath: string;
  deletedAt: number;
  size: number;
}

const DEFAULT_MIN_INTERVAL_MS = 2 * 60 * 1000; // 2 minutes
const MAX_SNAPSHOTS_PER_FILE = 30;
const MAX_SNAPSHOT_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const SAFE_ID_RE = /^[a-zA-Z0-9._-]+$/;

const lastSnapshotTime = new Map<string, number>();

function hashRelPath(relPath: string): string {
  const norm = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  return crypto.createHash("sha256").update(norm).digest("hex").slice(0, 24);
}

function assertSafeId(id: string, label: string): void {
  if (!id || !SAFE_ID_RE.test(id) || id.includes("..")) {
    throw new Error(`Invalid ${label} id`);
  }
}

async function atomicWriteLocal(targetPath: string, content: string): Promise<void> {
  await fsp.mkdir(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  await fsp.writeFile(tmp, content, "utf-8");
  await fsp.rename(tmp, targetPath);
}

/**
 * Capture a rolling local snapshot of `existingContent` before overwriting `relPath`.
 * Throttled per `(vaultPath, relPath)` to avoid filling disk on every keystroke.
 */
export async function captureSnapshot(
  vaultPath: string,
  relPath: string,
  existingContent: string,
  opts: { minIntervalMs?: number; nowMs?: number } = {},
): Promise<boolean> {
  if (!existingContent) return false;
  const normRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (normRel.startsWith(".grimoire/") || normRel.startsWith(".trash/")) return false;

  const now = opts.nowMs ?? Date.now();
  const minInterval = opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const throttleKey = `${path.resolve(vaultPath)}::${normRel}`;
  const prev = lastSnapshotTime.get(throttleKey) ?? 0;
  if (now - prev < minInterval) return false;

  const bucketDir = resolveCanonicalVaultPath(vaultPath, `.grimoire/history/${hashRelPath(normRel)}`);
  await fsp.mkdir(bucketDir, { recursive: true });

  const snapName = `${now}.md`;
  const snapFull = path.join(bucketDir, snapName);
  await atomicWriteLocal(snapFull, existingContent);
  lastSnapshotTime.set(throttleKey, now);

  // Prune old snapshots (> MAX_SNAPSHOTS_PER_FILE or > MAX_SNAPSHOT_AGE_MS)
  try {
    const entries = (await fsp.readdir(bucketDir))
      .filter((f) => f.endsWith(".md"))
      .sort()
      .reverse();
    const cutoff = now - MAX_SNAPSHOT_AGE_MS;
    for (let i = 0; i < entries.length; i++) {
      const ts = parseInt(entries[i].replace(/\.md$/, ""), 10);
      if (i >= MAX_SNAPSHOTS_PER_FILE || (Number.isFinite(ts) && ts < cutoff)) {
        await fsp.unlink(path.join(bucketDir, entries[i])).catch(() => { /* ignore */ });
      }
    }
  } catch {
    // best-effort prune
  }

  return true;
}

export async function listSnapshots(vaultPath: string, relPath: string): Promise<SnapshotEntry[]> {
  const normRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const bucketDir = resolveCanonicalVaultPath(vaultPath, `.grimoire/history/${hashRelPath(normRel)}`);
  if (!fs.existsSync(bucketDir)) return [];

  const files = await fsp.readdir(bucketDir);
  const out: SnapshotEntry[] = [];
  for (const f of files) {
    if (!f.endsWith(".md")) continue;
    const ts = parseInt(f.replace(/\.md$/, ""), 10);
    if (!Number.isFinite(ts)) continue;
    try {
      const stat = await fsp.stat(path.join(bucketDir, f));
      out.push({ id: f, timestamp: ts, size: stat.size });
    } catch {
      // skip
    }
  }
  out.sort((a, b) => b.timestamp - a.timestamp);
  return out;
}

export async function readSnapshot(vaultPath: string, relPath: string, snapshotId: string): Promise<string> {
  assertSafeId(snapshotId, "snapshot");
  const normRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const full = resolveCanonicalVaultPath(vaultPath, `.grimoire/history/${hashRelPath(normRel)}/${snapshotId}`);
  return fsp.readFile(full, "utf-8");
}

export async function restoreSnapshot(vaultPath: string, relPath: string, snapshotId: string): Promise<string> {
  const content = await readSnapshot(vaultPath, relPath, snapshotId);
  const targetFull = resolveCanonicalVaultPath(vaultPath, relPath);
  // Capture current state before restoring so restore itself is reversible
  if (fs.existsSync(targetFull)) {
    const current = await fsp.readFile(targetFull, "utf-8").catch(() => "");
    if (current && current !== content) {
      await captureSnapshot(vaultPath, relPath, current, { minIntervalMs: 0 });
    }
  }
  await atomicWriteLocal(targetFull, content);
  return content;
}

/**
 * Soft-delete a vault file into `.trash/` with a metadata sidecar so it can be
 * restored to its original path later.
 */
export async function moveToTrash(vaultPath: string, relPath: string): Promise<TrashEntry> {
  const normRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const srcFull = resolveCanonicalVaultPath(vaultPath, normRel);
  if (!fs.existsSync(srcFull)) {
    throw new Error(`File not found: ${normRel}`);
  }
  const stat = await fsp.stat(srcFull);
  if (!stat.isFile()) {
    throw new Error("Only files can be moved to trash");
  }

  const trashDir = resolveCanonicalVaultPath(vaultPath, ".trash");
  await fsp.mkdir(trashDir, { recursive: true });

  const now = Date.now();
  const base = path.basename(normRel).replace(/[^a-zA-Z0-9._-]/g, "_");
  const id = `${now}-${Math.random().toString(36).slice(2, 6)}-${base}`;
  const destFull = resolveCanonicalVaultPath(vaultPath, `.trash/${id}`);
  const metaFull = resolveCanonicalVaultPath(vaultPath, `.trash/${id}.meta.json`);

  const meta: TrashEntry = { id, originalPath: normRel, deletedAt: now, size: stat.size };
  await atomicWriteLocal(metaFull, JSON.stringify(meta, null, 2));
  try {
    await fsp.rename(srcFull, destFull);
  } catch (err) {
    await fsp.unlink(metaFull).catch(() => undefined);
    throw err;
  }
  return meta;
}

export async function listTrash(vaultPath: string): Promise<TrashEntry[]> {
  const trashDir = resolveCanonicalVaultPath(vaultPath, ".trash");
  if (!fs.existsSync(trashDir)) return [];

  const entries = await fsp.readdir(trashDir);
  const out: TrashEntry[] = [];
  for (const name of entries) {
    if (name.endsWith(".meta.json")) continue;
    const full = path.join(trashDir, name);
    const metaPath = `${full}.meta.json`;
    try {
      const stat = await fsp.stat(full);
      if (!stat.isFile()) continue;
      if (fs.existsSync(metaPath)) {
        const meta = JSON.parse(await fsp.readFile(metaPath, "utf-8")) as TrashEntry;
        out.push({
          id: name,
          originalPath: meta.originalPath || name,
          deletedAt: meta.deletedAt || Math.floor(stat.mtimeMs),
          size: stat.size,
        });
      } else {
        out.push({
          id: name,
          originalPath: name,
          deletedAt: Math.floor(stat.mtimeMs),
          size: stat.size,
        });
      }
    } catch {
      // skip
    }
  }
  out.sort((a, b) => b.deletedAt - a.deletedAt);
  return out;
}

const trashRestoreQueues = new Map<string, Promise<unknown>>();

function serializeTrashRestore<T>(vaultPath: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(vaultPath);
  const prev = trashRestoreQueues.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.then(
    () => undefined,
    () => undefined,
  ).finally(() => {
    if (trashRestoreQueues.get(key) === cleanup) {
      trashRestoreQueues.delete(key);
    }
  });
  trashRestoreQueues.set(key, cleanup);
  return next;
}

export function restoreTrashItem(vaultPath: string, trashId: string): Promise<{ restoredPath: string }> {
  return serializeTrashRestore(vaultPath, async () => {
    assertSafeId(trashId, "trash");
    const srcFull = resolveCanonicalVaultPath(vaultPath, `.trash/${trashId}`);
    const metaFull = resolveCanonicalVaultPath(vaultPath, `.trash/${trashId}.meta.json`);
    if (!fs.existsSync(srcFull)) {
      throw new Error(`Trash item not found: ${trashId}`);
    }

    let originalPath = trashId;
    if (fs.existsSync(metaFull)) {
      try {
        const meta = JSON.parse(await fsp.readFile(metaFull, "utf-8")) as Partial<TrashEntry>;
        if (meta.originalPath) originalPath = meta.originalPath;
      } catch {
        // fallback to trashId
      }
    }

    let destRel = originalPath;
    let destFull = resolveCanonicalVaultPath(vaultPath, destRel);
    let suffix = 1;
    while (fs.existsSync(destFull)) {
      const ext = path.extname(originalPath);
      const stem = originalPath.slice(0, originalPath.length - ext.length);
      destRel = `${stem} (restored ${Date.now()}-${suffix++})${ext}`;
      destFull = resolveCanonicalVaultPath(vaultPath, destRel);
    }

    await fsp.mkdir(path.dirname(destFull), { recursive: true });
    await fsp.rename(srcFull, destFull);
    await fsp.unlink(metaFull).catch(() => { /* ignore */ });
    return { restoredPath: destRel };
  });
}

export async function emptyTrash(vaultPath: string, ids?: string[]): Promise<{ removed: number }> {
  const trashDir = resolveCanonicalVaultPath(vaultPath, ".trash");
  if (!fs.existsSync(trashDir)) return { removed: 0 };
  if (Array.isArray(ids)) {
    let removed = 0;
    const unique = new Set(ids);
    for (const id of unique) {
      assertSafeId(id, "trash");
      const dataFull = resolveCanonicalVaultPath(vaultPath, `.trash/${id}`);
      const metaFull = resolveCanonicalVaultPath(vaultPath, `.trash/${id}.meta.json`);
      let deletedData = false;
      try {
        await fsp.unlink(dataFull);
        deletedData = true;
      } catch {
        // already removed or missing
      }
      await fsp.unlink(metaFull).catch(() => { /* ignore */ });
      if (deletedData) removed++;
    }
    return { removed };
  }
  const entries = await fsp.readdir(trashDir);
  let removed = 0;
  for (const name of entries) {
    await fsp.unlink(path.join(trashDir, name)).catch(() => { /* ignore */ });
    if (!name.endsWith(".meta.json")) removed++;
  }
  return { removed };
}

export function registerHistoryHandlers(): void {
  ipcMain.handle("history:list", async (_event, args: { vault: string; path: string }) => {
    assertAllowedVault(args.vault);
    return listSnapshots(args.vault, args.path);
  });

  ipcMain.handle("history:read", async (_event, args: { vault: string; path: string; snapshotId: string }) => {
    assertAllowedVault(args.vault);
    return readSnapshot(args.vault, args.path, args.snapshotId);
  });

  ipcMain.handle("history:restore", async (_event, args: { vault: string; path: string; snapshotId: string }) => {
    assertAllowedVault(args.vault);
    const content = await restoreSnapshot(args.vault, args.path, args.snapshotId);
    return { ok: true, content };
  });

  ipcMain.handle("trash:move", async (_event, args: { vault: string; path: string }) => {
    assertAllowedVault(args.vault);
    return moveToTrash(args.vault, args.path);
  });

  ipcMain.handle("trash:list", async (_event, args: { vault: string }) => {
    assertAllowedVault(args.vault);
    return listTrash(args.vault);
  });

  ipcMain.handle("trash:restore", async (_event, args: { vault: string; trashId: string }) => {
    assertAllowedVault(args.vault);
    return restoreTrashItem(args.vault, args.trashId);
  });

  ipcMain.handle("trash:empty", async (_event, args: { vault: string; ids?: string[] }) => {
    assertAllowedVault(args.vault);
    return emptyTrash(args.vault, args.ids);
  });
}
