import { ipcMain, app } from "electron";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { assertAllowedVault } from "./pathRegistry";
import * as os from "os";

// Per-vault advisory lock. A vault may be opened in separate Grimoire instances
// at the same time as long as they are DIFFERENT vaults — but the SAME vault
// must never be writable by two processes at once (interleaved autosaves /
// SQLite contention can corrupt notes). We guard that with a lock file at
// "<vault>/.grimoire/.lock" created atomically via write-temp + link (or O_EXCL).
//
// Crash / power-loss safety: the lock records the owning PID + host. If a lock
// is found whose PID is no longer alive (same host), it is treated as stale and
// reclaimed on the next open — so an unclean shutdown never permanently blocks a
// notebook. (A lock from a different host can't be liveness-checked remotely, so
// it is treated as held, erring toward protecting the data.)

export interface LockInfo {
  pid: number;
  host: string;
  startedAt: number;
  nonce?: string;
}

export interface AcquireResult {
  ok: boolean;
  heldBy?: LockInfo;
  reclaimed?: boolean;
}

// Lock files this process currently owns (canonical path -> true).
const held = new Set<string>();

function lockPathFor(vault: string): string {
  let base = path.resolve(vault);
  try { base = fs.realpathSync(base); } catch { /* not created yet */ }
  return path.join(base, ".grimoire", ".lock");
}

function pidAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM => the process exists but we can't signal it (still alive).
    return (e as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

const EMPTY_LOCK_GRACE_MS = 5_000;
const RECLAIM_MUTEX_STALE_MS = 10_000;

type ReadLockResult =
  | { status: "ok"; info: LockInfo }
  | { status: "missing" }
  | { status: "empty"; mtimeMs: number }
  | { status: "corrupt" }
  | { status: "error"; code?: string };

function readLockDetailed(lp: string): ReadLockResult {
  let raw: string;
  try {
    raw = fs.readFileSync(lp, "utf-8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { status: "missing" };
    return { status: "error", code };
  }
  if (!raw.trim()) {
    try {
      const st = fs.statSync(lp);
      return { status: "empty", mtimeMs: st.mtimeMs };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") return { status: "missing" };
      return { status: "error", code };
    }
  }
  try {
    const parsed = JSON.parse(raw) as LockInfo;
    if (typeof parsed.pid === "number" && typeof parsed.host === "string") {
      return { status: "ok", info: parsed };
    }
    return { status: "corrupt" };
  } catch {
    return { status: "corrupt" };
  }
}

function readLock(lp: string): LockInfo | null {
  const res = readLockDetailed(lp);
  return res.status === "ok" ? res.info : null;
}

// Atomically publish a fully-populated lock file so concurrent readers never
// observe an empty/half-written file and mistake a live lock for corruption.
function tryCreate(lp: string): boolean {
  const info: LockInfo = {
    pid: process.pid,
    host: os.hostname(),
    startedAt: Date.now(),
    nonce: crypto.randomUUID(),
  };
  const payload = JSON.stringify(info);
  const tmp = path.join(path.dirname(lp), `.lock-tmp-${process.pid}-${info.nonce}`);

  try {
    fs.writeFileSync(tmp, payload, { flag: "wx" });
    try {
      fs.linkSync(tmp, lp);
      return true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === "EEXIST") return false;
      // Fallback for filesystems that do not support hard links (e.g. FAT/exFAT)
      if (code === "EPERM" || code === "ENOTSUP" || code === "EXDEV" || code === "EACCES") {
        try {
          const fd = fs.openSync(lp, "wx");
          try {
            fs.writeSync(fd, payload);
          } finally {
            fs.closeSync(fd);
          }
          return true;
        } catch (err2) {
          if ((err2 as NodeJS.ErrnoException)?.code === "EEXIST") return false;
          throw err2;
        }
      }
      throw e;
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* already cleaned */ }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "EEXIST") return false;
    throw e;
  }
}

function tryAcquireReclaimMutex(lp: string): string | null {
  const mutexPath = path.join(path.dirname(lp), ".lock-reclaim");
  const attempt = (): boolean => {
    try {
      const fd = fs.openSync(mutexPath, "wx");
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname(), startedAt: Date.now() }));
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "EEXIST") return false;
      throw e;
    }
  };
  if (attempt()) return mutexPath;
  // Recover an abandoned reclaim mutex only if it is demonstrably stale.
  try {
    const st = fs.statSync(mutexPath);
    if (Date.now() - st.mtimeMs >= RECLAIM_MUTEX_STALE_MS) {
      try { fs.unlinkSync(mutexPath); } catch { /* raced */ }
      if (attempt()) return mutexPath;
    }
  } catch { /* gone or unreadable */ }
  return null;
}

function safeReclaimStale(lp: string, staleSnapshot: LockInfo | null): boolean {
  // Serialize owner check + rename + replacement across concurrent reclaimers.
  const mutexPath = tryAcquireReclaimMutex(lp);
  if (!mutexPath) return false;

  try {
    const current = readLockDetailed(lp);
    if (current.status === "error") return false;
    if (current.status === "missing") return tryCreate(lp);
    if (current.status === "empty") {
      // An empty lock may be in the middle of openSync("wx") + writeSync publication.
      if (Date.now() - current.mtimeMs < EMPTY_LOCK_GRACE_MS) return false;
    } else if (current.status === "ok") {
      if (current.info.pid === process.pid) return true;
      const sameHost = current.info.host === os.hostname();
      if (!sameHost || pidAlive(current.info.pid)) return false;
      if (staleSnapshot && (current.info.pid !== staleSnapshot.pid || current.info.nonce !== staleSnapshot.nonce)) {
        return false;
      }
    }

    const staleTmp = path.join(path.dirname(lp), `.lock-stale-${process.pid}-${crypto.randomUUID()}`);
    try {
      fs.renameSync(lp, staleTmp);
      try { fs.unlinkSync(staleTmp); } catch { /* ignore */ }
    } catch {
      return false;
    }
    return tryCreate(lp);
  } finally {
    try { fs.unlinkSync(mutexPath); } catch { /* ignore */ }
  }
}

export function acquireVaultLock(vault: string): AcquireResult {
  const lp = lockPathFor(vault);
  if (held.has(lp)) return { ok: true }; // already ours (e.g. re-open same vault)

  fs.mkdirSync(path.dirname(lp), { recursive: true });

  if (tryCreate(lp)) {
    held.add(lp);
    return { ok: true };
  }

  // Lock exists — inspect the owner.
  const inspected = readLockDetailed(lp);
  if (inspected.status === "error") {
    // Non-ENOENT filesystem read error is inconclusive — refuse reclamation.
    return { ok: false };
  }
  if (inspected.status === "missing") {
    if (tryCreate(lp)) {
      held.add(lp);
      return { ok: true };
    }
    return { ok: false, heldBy: readLock(lp) ?? undefined };
  }
  if (inspected.status === "ok") {
    const info = inspected.info;
    if (info.pid === process.pid) {
      held.add(lp);
      return { ok: true };
    }
    const sameHost = info.host === os.hostname();
    if (sameHost && !pidAlive(info.pid)) {
      if (safeReclaimStale(lp, info)) {
        held.add(lp);
        return { ok: true, reclaimed: true };
      }
      return { ok: false, heldBy: readLock(lp) ?? info };
    }
    // Live owner, or a different host we cannot liveness-check → genuinely held.
    return { ok: false, heldBy: info };
  }
  if (inspected.status === "empty" && Date.now() - inspected.mtimeMs < EMPTY_LOCK_GRACE_MS) {
    // Likely an active writer finishing the openSync("wx") fallback publication.
    return { ok: false };
  }

  // Corrupt or abandoned empty lock — reclaim atomically under mutex.
  if (safeReclaimStale(lp, null)) {
    held.add(lp);
    return { ok: true, reclaimed: true };
  }
  return { ok: false, heldBy: readLock(lp) ?? undefined };
}

export function releaseVaultLock(vault: string): void {
  const lp = lockPathFor(vault);
  if (!held.has(lp)) return; // only release locks we actually own
  try { fs.unlinkSync(lp); } catch { /* already gone */ }
  held.delete(lp);
}

function releaseAll(): void {
  for (const lp of [...held]) {
    try { fs.unlinkSync(lp); } catch { /* already gone */ }
    held.delete(lp);
  }
}

// Windows of THIS process holding each lock. A secondary note window opens
// the same vault; closing it must not release the lock the main window still
// needs, so the file is only removed when the last holder lets go (P1-5).
// Primary notebook windows are strictly one-per-vault across both processes
// AND windows of the same process (`primaryHolders`).
const holders = new Map<string, Set<number>>();
const primaryHolders = new Map<string, number>();
const secondaryWebContents = new Set<number>();

/** Mark a BrowserWindow created by main's `window:open-note` as a secondary note window. */
export function registerSecondaryWindow(webContents: Electron.WebContents): void {
  const id = webContents.id;
  secondaryWebContents.add(id);
  webContents.once("destroyed", () => {
    secondaryWebContents.delete(id);
  });
}

export function getPrimaryHolderWebContentsId(vault: string): number | null {
  const lp = lockPathFor(vault);
  return primaryHolders.get(lp) ?? null;
}

function releaseFor(vault: string, webContentsId: number): void {
  const lp = lockPathFor(vault);
  if (primaryHolders.get(lp) === webContentsId) {
    primaryHolders.delete(lp);
  }
  const set = holders.get(lp);
  if (set) {
    set.delete(webContentsId);
    if (set.size > 0) return; // another window still uses this vault
    holders.delete(lp);
  }
  releaseVaultLock(vault);
}

export function registerVaultLockHandlers(): void {
  ipcMain.handle("vault:acquire-lock", (e, args: { vault: string }) => {
    assertAllowedVault(args.vault);
    const lp = lockPathFor(args.vault);
    const id = e.sender.id;
    // Derive secondary role strictly from main-process window registry.
    const isSecondary = secondaryWebContents.has(id);

    // Enforce per-vault exclusivity across primary windows in the same process.
    if (!isSecondary) {
      const existingPrimary = primaryHolders.get(lp);
      if (existingPrimary !== undefined && existingPrimary !== id) {
        return {
          ok: false,
          heldBy: readLock(lp) ?? { pid: process.pid, host: os.hostname(), startedAt: Date.now() },
        };
      }
    }

    const result = acquireVaultLock(args.vault);
    if (result.ok) {
      const set = holders.get(lp) ?? new Set<number>();
      const isNewHolder = !set.has(id);
      set.add(id);
      holders.set(lp, set);
      if (!isSecondary) {
        primaryHolders.set(lp, id);
      }
      if (isNewHolder) {
        e.sender.once("destroyed", () => releaseFor(args.vault, id));
      }
    }
    return result;
  });
  ipcMain.handle("vault:release-lock", (e, args: { vault: string }) => {
    releaseFor(args.vault, e.sender.id);
    return true;
  });
  // Backstop: release every held lock on clean shutdown, even if the renderer
  // didn't. (Unclean shutdowns are handled by the stale-PID reclaim on reopen.)
  app.on("will-quit", releaseAll);
}
