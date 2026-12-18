/**
 * Cloud sync engine — provider-agnostic, two-way, keep-both.
 *
 * Each run compares three views of every path:
 *   - the local vault (LocalFs.list)
 *   - the remote folder (RemoteProvider.list)
 *   - SyncState: what both sides held after the last successful sync
 *
 * and applies the classic three-way rules:
 *
 *   local changed, remote same     → upload
 *   remote changed, local same     → download
 *   both changed (or both new)     → equal bytes? record. Otherwise KEEP BOTH:
 *                                    the remote version is written next to the
 *                                    note as "<stem>.conflict-<device>-<ts>.<ext>"
 *                                    (uploaded too, so every device sees it) and
 *                                    the local version wins the original path.
 *   deleted locally, remote same   → move remote file to the provider's bin
 *   deleted remotely, local same   → move local file to the vault's cloud trash
 *   deleted on one side, edited on the other → the edit wins (resurrect)
 *
 * Safety rails:
 *   - Nothing is ever hard-deleted: remote deletes go to the provider's recycle
 *     bin, local deletes go to .grimoire/cloud-trash/.
 *   - A run that would delete a large share of the vault on either side aborts
 *     (MassDeleteError) unless the caller explicitly allows it — protects
 *     against a renamed/emptied remote folder wiping the vault.
 *   - Before overwriting a local file the engine re-stats it; if it changed
 *     since the listing (autosave, another app) or the editor holds unsaved
 *     edits for it, the download is diverted into a conflict copy instead.
 *   - Per-file failures are reported and leave that file's state untouched, so
 *     the next run retries it.
 */

import { buildConflictPath } from "@/lib/conflictPath";
import { bytesEqual, sha256Hex } from "./bytes";
import type {
  LocalEntry, LocalFs, RemoteEntry, RemoteProvider, SyncConflict, SyncReport, SyncState, SyncedFile,
} from "./types";
import { RemoteChangedError } from "./types";

export const CLOUD_TRASH_DIR = ".grimoire/cloud-trash";
export const SYNC_STATE_DIR = ".grimoire/cloud-sync";

/** Directories never synced (device-local caches, VCS, trash). */
const EXCLUDED_DIRS = new Set([".grimoire", ".git", ".trash", "node_modules", ".DS_Store"]);
const EXCLUDED_NAMES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

/** True for vault-relative paths the sync should carry. */
export function isSyncablePath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\")) return false;
  const segs = path.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return false;
  if (EXCLUDED_DIRS.has(segs[0])) return false;
  if (segs.slice(0, -1).some((s) => s === ".git" || s === "node_modules")) return false;
  const name = segs[segs.length - 1];
  if (EXCLUDED_NAMES.has(name)) return false;
  if (name.startsWith(".grimoire-tmp-")) return false; // atomic-write temp files
  if (name.startsWith("~$")) return false; // Office lock files
  // iCloud placeholder for an evicted file: ".Name.md.icloud"
  if (name.startsWith(".") && name.endsWith(".icloud")) return false;
  // Obsidian per-device layout files churn constantly and conflict endlessly.
  if (segs[0] === ".obsidian" && /^workspace(-mobile)?\.json$/.test(name)) return false;
  return true;
}

export class MassDeleteError extends Error {
  constructor(public localDeletes: number, public remoteDeletes: number, public tracked: number) {
    super(
      `Sync stopped: it would delete ${localDeletes} file(s) on this device and ${remoteDeletes} in the cloud ` +
        `(of ${tracked} synced). If that is what you want, run "Sync now" and confirm the deletion.`,
    );
    this.name = "MassDeleteError";
  }
}

export interface SyncOptions {
  local: LocalFs;
  remote: RemoteProvider;
  state: SyncState;
  deviceId: string;
  /** True when the editor holds unsaved edits for this vault-relative path. */
  isDirty?: (path: string) => boolean;
  /** Skip the mass-delete guard (only after the user confirmed). */
  allowMassDelete?: boolean;
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
  now?: () => Date;
}

export function emptyState(provider: SyncState["provider"]): SyncState {
  return { version: 1, provider, files: {} };
}

function sameStat(a: LocalEntry | null | undefined, b: LocalEntry | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.size === b.size && a.mtime === b.mtime;
}

/** Deletions this run would perform at most — computed before touching anything. */
export function countPlannedDeletes(
  local: Map<string, LocalEntry>,
  remote: Map<string, RemoteEntry>,
  state: SyncState,
): { localDeletes: number; remoteDeletes: number; tracked: number } {
  let localDeletes = 0;
  let remoteDeletes = 0;
  let tracked = 0;
  for (const [path, prev] of Object.entries(state.files)) {
    if (!isSyncablePath(path)) continue;
    tracked++;
    const L = local.get(path);
    const R = remote.get(path);
    if (L && !R) localDeletes++;
    if (!L && R && R.rev === prev.remoteRev) remoteDeletes++;
  }
  return { localDeletes, remoteDeletes, tracked };
}

function exceedsDeleteLimit(deletes: number, tracked: number): boolean {
  return deletes > 10 && deletes > tracked * 0.3;
}

async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

export async function runSync(opts: SyncOptions): Promise<{ state: SyncState; report: SyncReport }> {
  const { local, remote, deviceId } = opts;
  const isDirty = opts.isDirty ?? (() => false);
  const now = opts.now ?? (() => new Date());
  const prevFiles = opts.state.files;
  const next: Record<string, SyncedFile> = { ...prevFiles };

  const report: SyncReport = {
    uploaded: [], downloaded: [], deletedLocal: [], deletedRemote: [],
    conflicts: [], errors: [], changedLocal: [],
  };

  const [localAll, remoteAll] = await Promise.all([local.list(), remote.list()]);
  const localList = new Map([...localAll].filter(([p]) => isSyncablePath(p)));
  const remoteList = new Map([...remoteAll].filter(([p]) => isSyncablePath(p)));

  if (!opts.allowMassDelete) {
    const plan = countPlannedDeletes(localList, remoteList, opts.state);
    const remoteVanished = plan.tracked > 0 && remoteList.size === 0;
    if (
      remoteVanished ||
      exceedsDeleteLimit(plan.localDeletes, plan.tracked) ||
      exceedsDeleteLimit(plan.remoteDeletes, plan.tracked)
    ) {
      throw new MassDeleteError(plan.localDeletes, plan.remoteDeletes, plan.tracked);
    }
  }

  const record = (path: string, hash: string, l: LocalEntry, r: RemoteEntry) => {
    next[path] = { hash, localSize: l.size, localMtime: l.mtime, remoteId: r.id, remoteRev: r.rev };
  };

  /** Write a version that lost the race next to `path`, locally and remotely. */
  const preserveCopy = async (path: string, bytes: Uint8Array, reason: SyncConflict["reason"]) => {
    let conflictPath = buildConflictPath(path, deviceId, now());
    // Two conflicts on the same note within one second: disambiguate.
    for (let n = 2; localList.has(conflictPath) || (await local.stat(conflictPath)); n++) {
      conflictPath = buildConflictPath(path, `${deviceId}-${n}`, now());
    }
    const l = await local.write(conflictPath, bytes);
    localList.set(conflictPath, l);
    report.changedLocal.push(conflictPath);
    const r = await remote.upload(conflictPath, bytes);
    record(conflictPath, await sha256Hex(bytes), l, r);
    report.conflicts.push({ path, conflictPath, reason });
  };

  /**
   * Download `R` to `path`, unless the local file moved on since we listed it
   * (expected = what we listed) or the editor has unsaved edits for it — then
   * keep both instead of overwriting.
   */
  const downloadTo = async (path: string, R: RemoteEntry, expected: LocalEntry | undefined) => {
    const bytes = await remote.download(path, R);
    const hash = await sha256Hex(bytes);
    const current = await local.stat(path);
    if (isDirty(path) || !sameStat(current, expected)) {
      await preserveCopy(path, bytes, isDirty(path) ? "unsaved-edits" : "edited-while-syncing");
      // Baseline = the remote version; the newer local copy now differs from
      // it, so the next run uploads it (no second conflict).
      next[path] = { hash, localSize: -1, localMtime: -1, remoteId: R.id, remoteRev: R.rev };
      return;
    }
    const l = await local.write(path, bytes);
    record(path, hash, l, R);
    report.downloaded.push(path);
    report.changedLocal.push(path);
  };

  const upload = async (path: string, bytes: Uint8Array, hash: string, L: LocalEntry, R?: RemoteEntry) => {
    const r = await remote.upload(path, bytes, R);
    record(path, hash, L, r);
    report.uploaded.push(path);
  };

  const reconcile = async (path: string) => {
    const prev = prevFiles[path];
    const L = localList.get(path);
    const R = remoteList.get(path);

    if (!L && !R) {
      delete next[path];
      return;
    }

    // Local change detection: cheap stat comparison first, hash only on mismatch.
    let localBytes: Uint8Array | undefined;
    let localHash: string | undefined;
    let localChanged = false;
    if (L) {
      if (!prev || L.size !== prev.localSize || L.mtime !== prev.localMtime) {
        localBytes = await local.read(path);
        localHash = await sha256Hex(localBytes);
        localChanged = !prev || localHash !== prev.hash;
      }
    }
    const readLocal = async () => {
      if (!localBytes) {
        localBytes = await local.read(path);
        localHash = await sha256Hex(localBytes);
      }
      return { bytes: localBytes, hash: localHash! };
    };
    const remoteChanged = !!R && (!prev || R.rev !== prev.remoteRev);

    // ── Both sides present ────────────────────────────────────────────────
    if (L && R) {
      if (!localChanged && !remoteChanged) {
        if (prev && (L.size !== prev.localSize || L.mtime !== prev.localMtime)) {
          next[path] = { ...prev, localSize: L.size, localMtime: L.mtime }; // touched, same bytes
        }
        return;
      }
      if (localChanged && !remoteChanged) {
        const { bytes, hash } = await readLocal();
        return upload(path, bytes, hash, L, R);
      }
      if (!localChanged && remoteChanged) {
        return downloadTo(path, R, L);
      }
      // Both changed, or both created independently.
      const { bytes, hash } = await readLocal();
      const remoteBytes = await remote.download(path, R);
      if (bytesEqual(bytes, remoteBytes)) {
        record(path, hash, L, R);
        return;
      }
      await preserveCopy(path, remoteBytes, prev ? "both-changed" : "both-created");
      return upload(path, bytes, hash, L, R);
    }

    // ── Only local ────────────────────────────────────────────────────────
    if (L && !R) {
      if (prev && !localChanged && !isDirty(path)) {
        // Deleted in the cloud and untouched here → follow the delete.
        await local.trash(path);
        delete next[path];
        report.deletedLocal.push(path);
        report.changedLocal.push(path);
        return;
      }
      // New here, or edited here after being deleted elsewhere → (re)upload.
      const { bytes, hash } = await readLocal();
      return upload(path, bytes, hash, L);
    }

    // ── Only remote ───────────────────────────────────────────────────────
    if (!L && R) {
      if (prev && !remoteChanged && !isDirty(path)) {
        // Deleted here and untouched in the cloud → follow the delete.
        await remote.remove(path, R);
        delete next[path];
        report.deletedRemote.push(path);
        return;
      }
      return downloadTo(path, R, undefined);
    }
  };

  const paths = [...new Set([...localList.keys(), ...remoteList.keys(), ...Object.keys(prevFiles)])].sort();
  let done = 0;
  await runPool(paths, opts.concurrency ?? 4, async (path) => {
    try {
      await reconcile(path);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      report.errors.push({ path, message });
      if (!(err instanceof RemoteChangedError)) console.warn(`[cloud-sync] ${path}:`, err);
    } finally {
      opts.onProgress?.(++done, paths.length);
    }
  });

  for (const p of Object.keys(next)) {
    if (!isSyncablePath(p)) delete next[p];
  }

  return {
    state: { ...opts.state, files: next, lastSyncAt: now().getTime() },
    report,
  };
}
