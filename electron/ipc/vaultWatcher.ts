/**
 * Watches a vault for changes made outside Grimoire (sync, git, other editors).
 *
 * chokidar, used before, opens one operating-system watch per FILE. On a vault
 * with 56,000 files that meant 59,000 handles and seconds of stalls right after
 * opening. This opens one per vault where the system can watch a whole tree
 * (macOS, Windows) and one per FOLDER elsewhere. It keeps the names it has seen
 * to tell a new file from a changed one, and reports the events chokidar did.
 */
import * as fs from "fs";
import * as fsp from "fs/promises";
import * as path from "path";

export type WatchEvent = "add" | "addDir" | "change" | "unlink" | "unlinkDir";

export interface VaultWatcher {
  /** Resolves once every folder is being watched. */
  ready: Promise<void>;
  close(): void;
  /** Operating-system watches currently open. */
  watchCount(): number;
}

interface Options {
  /** Skip this vault-relative path and everything below it. */
  ignored: (relative: string) => boolean;
  /** A "change" of the vault folder itself means: anything may have changed. */
  onEvent: (event: WatchEvent, fullPath: string) => void;
}

/** Folder levels below the vault that are watched. */
const MAX_DEPTH = 8;
/** How long a path must be gone before it counts as deleted, not replaced. */
const REPLACE_MS = 100;
/** How long a file must stay unchanged before it counts as fully written. */
const SETTLE_MS = 500;
/** Pause before reopening a watch the system gave up on. */
const REOPEN_MS = 5000;
/** Linux has no tree-wide watch: Node imitates it with one watch per file. */
const WATCHES_TREES = process.platform === "darwin" || process.platform === "win32";

type Kind = "file" | "dir";
interface Pending {
  timer: ReturnType<typeof setTimeout> | null;
  lastEvent: number;
  /** Size and time at the previous look, to spot a file still being written. */
  seen: string;
}

export function watchVault(root: string, { ignored, onEvent }: Options): VaultWatcher {
  const base = path.resolve(root);
  /** Every watched folder with the names it holds. */
  const dirs = new Map<string, Map<string, Kind>>();
  const watches = new Map<string, fs.FSWatcher>();
  const pending = new Map<string, Pending>();
  /** Last reported state of files that changed, to drop repeated events. */
  const reported = new Map<string, string>();
  /** Real location of each linked folder being followed, and of the vault. */
  const followed = new Map<string, string>();
  let closed = false;
  let isReady = false;
  let warned = false;

  const relative = (full: string) => path.relative(base, full);
  const depthOf = (full: string) => (full === base ? 0 : relative(full).split(path.sep).length);
  const isSkipped = (full: string) => full !== base && ignored(relative(full));

  function warn(err: unknown): void {
    if (warned || closed) return;
    warned = true;
    console.warn("Some folders can't be watched for outside changes:", err);
  }

  function openWatch(target: string, recursive: boolean): void {
    watches.get(target)?.close();
    watches.delete(target);
    try {
      const isDir = dirs.has(target);
      // A linked file: Windows would watch the link itself, not what it points to.
      const w = fs.watch(isDir ? target : fs.realpathSync(target), { recursive }, (_type, name) => {
        if (!isDir) touch(target);
        else if (name) touch(path.join(target, name.toString()));
        else refresh(target, false).catch(warn); // events were dropped
      });
      w.on("error", (err) => {
        // Windows reports this when the watched folder is deleted.
        w.close();
        if (watches.get(target) === w) watches.delete(target);
        if (!fs.existsSync(target)) {
          touch(target);
          return;
        }
        warn(err);
        setTimeout(() => {
          if (closed || watches.has(target)) return;
          if (dirs.has(target)) refresh(target, true).catch(warn);
          else touch(target);
        }, REOPEN_MS).unref();
      });
      watches.set(target, w);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") warn(err);
    }
  }

  function touch(full: string): void {
    if (closed || isSkipped(full) || depthOf(full) > MAX_DEPTH + 1) return;
    const p = pending.get(full) ?? { timer: null, lastEvent: 0, seen: "" };
    p.lastEvent = Date.now();
    pending.set(full, p);
    // Until the first scan is done, a known file would look like a new one.
    if (isReady && !p.timer) schedule(full, p, REPLACE_MS);
  }

  function schedule(full: string, p: Pending, ms: number): void {
    if (p.timer) clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      p.timer = null;
      check(full, p).catch(warn);
    }, ms);
  }

  async function check(full: string, p: Pending): Promise<void> {
    const startedAt = p.lastEvent;
    const stat = await fsp.stat(full).catch(() => null);
    if (closed || pending.get(full) !== p) return;
    const siblings = dirs.get(path.dirname(full));
    const known: Kind | undefined = full === base ? "dir" : siblings?.get(path.basename(full));

    if (stat?.isFile() && known !== "dir" && siblings) {
      const state = `${stat.size}:${stat.mtimeMs}:${stat.ino}`;
      const quietFor = Date.now() - p.lastEvent;
      if (quietFor < SETTLE_MS || state !== p.seen) {
        p.seen = state;
        schedule(full, p, Math.max(REPLACE_MS, SETTLE_MS - quietFor));
        return;
      }
      pending.delete(full);
      siblings.set(path.basename(full), "file");
      // A watch on a linked file is lost when its target is replaced.
      if (watches.has(full)) openWatch(full, false);
      else await watchIfLinked(full);
      if (closed || (known && reported.get(full) === state)) return;
      reported.set(full, state);
      onEvent(known ? "change" : "add", full);
      return;
    }

    pending.delete(full);
    const isDir = stat?.isDirectory() ?? false;
    // Gone, or replaced by the other kind.
    if (known && !(known === "dir" && isDir)) remove(full, known);
    if (isDir) {
      // A folder with its own watch may be a new one under the old name, and
      // the watch would still be on the old one. Such events are rare.
      if (dirs.has(full)) await (hasOwnWatch(full) ? refresh(full, true) : scan(full, false));
      else if (!siblings) touch(path.dirname(full)); // its scan finds this one
      else await addDir(full, false);
    } else if (stat?.isFile()) {
      // It replaced a folder, or its folder is not known yet.
      touch(siblings ? full : path.dirname(full));
    }
    // Something happened while we were looking.
    if (p.lastEvent !== startedAt) touch(full);
  }

  function remove(full: string, kind: Kind): void {
    if (kind === "dir") {
      for (const [name, childKind] of dirs.get(full) ?? []) remove(path.join(full, name), childKind);
      dirs.delete(full);
      followed.delete(full);
    }
    dirs.get(path.dirname(full))?.delete(path.basename(full));
    watches.get(full)?.close();
    watches.delete(full);
    reported.delete(full);
    if (!closed) onEvent(kind === "dir" ? "unlinkDir" : "unlink", full);
  }

  const hasOwnWatch = (dir: string) => !WATCHES_TREES || dir === base || followed.has(dir);

  /** Look at a folder and everything below it again after missing events. */
  async function refresh(top: string, reopen: boolean): Promise<void> {
    for (const dir of [...dirs.keys()]) {
      if (closed) return;
      if (dir !== top && !dir.startsWith(top + path.sep)) continue;
      if (reopen && hasOwnWatch(dir)) openWatch(dir, WATCHES_TREES);
      await scan(dir, false);
    }
    // Known files may have changed too, and only the file list has their times.
    if (!closed) onEvent("change", base);
  }

  async function watchIfLinked(full: string): Promise<void> {
    const link = await fsp.lstat(full).catch(() => null);
    if (!closed && link?.isSymbolicLink()) openWatch(full, false);
  }

  async function addDir(full: string, initial: boolean): Promise<void> {
    if (depthOf(full) > MAX_DEPTH) return;
    const link = await fsp.lstat(full).catch(() => null);
    if (!link || closed || dirs.has(full)) return;
    const linked = link.isSymbolicLink();
    if (linked) {
      const real = await fsp.realpath(full).catch(() => null);
      if (!real || closed || [...followed.values()].includes(real)) return; // a loop
      followed.set(full, real);
    }
    dirs.get(path.dirname(full))?.set(path.basename(full), "dir");
    dirs.set(full, new Map());
    // Watch before reading, so nothing created in between is missed.
    if (!WATCHES_TREES || linked) openWatch(full, WATCHES_TREES);
    if (!initial) onEvent("addDir", full);
    await scan(full, initial);
  }

  /** Read a folder and compare it with what we know. */
  async function scan(dir: string, initial: boolean): Promise<void> {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => null);
    const names = dirs.get(dir);
    if (!entries || !names || closed) return;
    const found = new Set<string>();
    for (const e of entries) {
      const full = path.join(dir, e.name);
      found.add(e.name);
      if (isSkipped(full)) continue;
      let isDir = e.isDirectory();
      let isFile = e.isFile();
      if (e.isSymbolicLink()) {
        const target = await fsp.stat(full).catch(() => null);
        isDir = target?.isDirectory() ?? false;
        isFile = target?.isFile() ?? false;
      }
      if (closed) return;
      if (isDir) {
        if (!dirs.has(full)) await addDir(full, initial);
      } else if (isFile && !names.has(e.name)) {
        if (initial) {
          names.set(e.name, "file");
          if (e.isSymbolicLink()) openWatch(full, false);
        } else {
          touch(full);
        }
      }
    }
    for (const name of names.keys()) if (!found.has(name)) touch(path.join(dir, name));
  }

  async function start(): Promise<void> {
    followed.set(base, await fsp.realpath(base).catch(() => base));
    if (closed) return;
    dirs.set(base, new Map());
    openWatch(base, WATCHES_TREES);
    await scan(base, true);
    isReady = true;
    for (const [full, p] of pending) if (!closed && !p.timer) schedule(full, p, REPLACE_MS);
  }

  return {
    ready: start(),
    close() {
      closed = true;
      for (const p of pending.values()) if (p.timer) clearTimeout(p.timer);
      for (const w of watches.values()) w.close();
      pending.clear();
      watches.clear();
      dirs.clear();
    },
    watchCount: () => watches.size,
  };
}
