import { ipcMain, app } from "electron";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { execFileSync } from "child_process";
import { assertAllowedVault } from "./pathRegistry";
import * as os from "os";

// Per-vault advisory lock. A vault may be opened in separate Grimoire instances
// at the same time as long as they are DIFFERENT vaults — but the SAME vault
// must never be writable by two processes of this user on the same machine at
// once (interleaved autosaves / SQLite contention can corrupt notes).
//
// Lock files are stored per-user under `~/.grimoire/locks/<hash>.lock` (mode
// `0o700`, keyed by SHA-256 of the canonical vault path) rather than inside
// `<vault>/.grimoire/.lock` or a world-writable temp dir, so synced vaults never
// carry another device's lock file and local temp-dir symlink/DoS issues are
// avoided.
//
// Crash / power-loss safety: the lock records the owning PID + host + OS boot
// identifier (when available). If a lock is found whose PID is no longer alive
// on this host — or whose boot ID differs from the current boot (protecting
// against PID reuse after a reboot without relying on wall-clock time) — it is
// treated as stale and reclaimed atomically on the next open.

export interface LockInfo {
  pid: number;
  host: string;
  startedAt: number;
  bootId?: string;
  nonce?: string;
  vault?: string;
}

export interface AcquireResult {
  ok: boolean;
  heldBy?: LockInfo;
  reclaimed?: boolean;
}

// Lock files this process currently owns (canonical lock file path -> true).
const held = new Set<string>();
let lockDirOverride: string | null = null;
let cachedBootId: string | null | undefined;

/** Override the lock directory in tests so unit tests never touch ~/.grimoire/locks. */
export function setLockDirForTests(dir: string | null): void {
  lockDirOverride = dir;
}

/** Override the OS boot identifier in tests (`undefined` restores auto-detection). */
export function setBootIdForTests(id: string | null | undefined): void {
  cachedBootId = id;
}

function getCurrentBootId(): string | null {
  if (cachedBootId !== undefined) return cachedBootId;
  try {
    if (process.platform === "linux") {
      const id = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim();
      cachedBootId = id || null;
      return cachedBootId;
    }
    if (process.platform === "darwin") {
      const id = execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], {
        encoding: "utf-8",
        timeout: 1000,
      }).trim();
      cachedBootId = id || null;
      return cachedBootId;
    }
  } catch {
    // Fall back to PID liveness checks only when no boot ID is available.
  }
  cachedBootId = null;
  return null;
}

function getLockDir(): string {
  return lockDirOverride ?? path.join(os.homedir(), ".grimoire", "locks");
}

function canonicalVaultPath(vault: string): string {
  const realpath = fs.realpathSync.native ?? fs.realpathSync;
  const resolved = path.resolve(vault);
  const trailing: string[] = [];
  let current = resolved;
  while (true) {
    try {
      const real = realpath(current);
      return trailing.length > 0 ? path.join(real, ...trailing.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      trailing.push(path.basename(current));
      current = parent;
    }
  }
}

export function lockPathFor(vault: string): string {
  const canonical = canonicalVaultPath(vault);
  // Preserve distinct paths on case-sensitive POSIX/APFS volumes (realpathSync.native
  // already canonicalizes on-disk casing on case-insensitive APFS/HFS+ volumes).
  const normalized = process.platform === "win32" ? canonical.toLowerCase() : canonical;
  const hash = crypto.createHash("sha256").update(normalized).digest("hex");
  return path.join(getLockDir(), `${hash}.lock`);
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

function isStaleSameHostLock(info: LockInfo): boolean {
  if (info.host !== os.hostname()) return false;
  if (!pidAlive(info.pid)) return true;
  const currentBootId = getCurrentBootId();
  if (currentBootId && typeof info.bootId === "string" && info.bootId.length > 0) {
    return info.bootId !== currentBootId;
  }
  return false;
}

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
function tryCreate(lp: string, canonicalVault: string): boolean {
  const bootId = getCurrentBootId();
  const info: LockInfo = {
    pid: process.pid,
    host: os.hostname(),
    startedAt: Date.now(),
    ...(bootId ? { bootId } : {}),
    nonce: crypto.randomUUID(),
    vault: canonicalVault,
  };
  const payload = JSON.stringify(info);
  const tmp = `${lp}.tmp-${process.pid}-${info.nonce}`;

  try {
    fs.writeFileSync(tmp, payload, { flag: "wx", mode: 0o600 });
    try {
      fs.linkSync(tmp, lp);
      return true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === "EEXIST") return false;
      // Fallback for filesystems that do not support hard links (e.g. FAT/exFAT/FUSE)
      if (
        code === "EPERM" ||
        code === "ENOTSUP" ||
        code === "EOPNOTSUPP" ||
        code === "ENOSYS" ||
        code === "EXDEV" ||
        code === "EACCES"
      ) {
        try {
          const fd = fs.openSync(lp, "wx", 0o600);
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
  const mutexPath = `${lp}.reclaim`;
  const attempt = (): boolean => {
    try {
      const fd = fs.openSync(mutexPath, "wx", 0o600);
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

function safeReclaimStale(lp: string, canonicalVault: string, staleSnapshot: LockInfo | null): boolean {
  // Serialize owner check + rename + replacement across concurrent reclaimers.
  const mutexPath = tryAcquireReclaimMutex(lp);
  if (!mutexPath) return false;

  try {
    const current = readLockDetailed(lp);
    if (current.status === "error") return false;
    if (current.status === "missing") return tryCreate(lp, canonicalVault);
    if (current.status === "empty") {
      // An empty lock may be in the middle of openSync("wx") + writeSync publication.
      if (Date.now() - current.mtimeMs < EMPTY_LOCK_GRACE_MS) return false;
    } else if (current.status === "ok") {
      if (current.info.pid === process.pid) return true;
      if (!isStaleSameHostLock(current.info)) return false;
      if (staleSnapshot && (current.info.pid !== staleSnapshot.pid || current.info.nonce !== staleSnapshot.nonce)) {
        return false;
      }
    }

    const staleTmp = `${lp}.stale-${process.pid}-${crypto.randomUUID()}`;
    try {
      fs.renameSync(lp, staleTmp);
      try { fs.unlinkSync(staleTmp); } catch { /* ignore */ }
    } catch {
      return false;
    }
    return tryCreate(lp, canonicalVault);
  } finally {
    try { fs.unlinkSync(mutexPath); } catch { /* ignore */ }
  }
}

export function acquireVaultLock(vault: string): AcquireResult {
  const canonical = canonicalVaultPath(vault);
  const lp = lockPathFor(vault);
  if (held.has(lp)) return { ok: true }; // already ours (e.g. re-open same vault)

  fs.mkdirSync(path.dirname(lp), { recursive: true, mode: 0o700 });

  if (tryCreate(lp, canonical)) {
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
    if (tryCreate(lp, canonical)) {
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
    if (isStaleSameHostLock(info)) {
      if (safeReclaimStale(lp, canonical, info)) {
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
  if (safeReclaimStale(lp, canonical, null)) {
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
