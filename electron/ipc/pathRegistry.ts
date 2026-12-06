import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/**
 * Absolute paths the renderer may touch outside the per-vault commands.
 *
 * The renderer gets two kinds of absolute path: an opened vault (any file
 * inside it is fair game) and a single file the user picked in a dialog or
 * dropped onto the window. Commands that take a bare absolute path
 * (read_binary_file, write_absolute_file, copy_file_to_vault's source and
 * the grimoire-asset:// protocol) check this registry, so injected script in
 * a note preview can't read or write arbitrary files on disk.
 */
const roots = new Set<string>();
const files = new Set<string>();
const parentDirs = new Set<string>();

function canonical(p: string): string {
  const abs = path.resolve(p);
  try { return fs.realpathSync(abs); } catch { /* not created yet */ }
  // For a path that doesn't exist yet, canonicalise the nearest existing ancestor
  // and append the remaining segments.
  let cur = path.dirname(abs);
  const rest: string[] = [path.basename(abs)];
  while (cur && !fs.existsSync(cur)) {
    const up = path.dirname(cur);
    if (up === cur) break;
    rest.unshift(path.basename(cur));
    cur = up;
  }
  try {
    return path.join(fs.realpathSync(cur), ...rest);
  } catch {
    return abs;
  }
}

/** Register an opened vault folder. Refuses the filesystem root and the home folder itself. */
export function allowRoot(dir: string): boolean {
  if (!dir || !path.isAbsolute(dir)) return false;
  const c = canonical(dir);
  if (c === path.parse(c).root) return false;
  if (c === canonical(os.homedir())) return false;
  roots.add(c);
  return true;
}

/** Register a user-chosen parent directory (from dialog:open) where a new vault may be created. */
export function allowParentDir(dir: string): boolean {
  if (!dir || !path.isAbsolute(dir)) return false;
  const c = canonical(dir);
  if (c === path.parse(c).root) return false;
  parentDirs.add(c);
  return true;
}

export function isAllowedParentDir(dir: string): boolean {
  if (!dir || !path.isAbsolute(dir)) return false;
  if (dir.split(/[\\/]/).includes("..")) return false;
  return parentDirs.has(canonical(dir));
}

/** Register one file the user explicitly chose (open/save dialog or drag-and-drop). */
export function allowFile(file: string): void {
  if (file && path.isAbsolute(file)) files.add(canonical(file));
}

function under(p: string, set: Set<string>): boolean {
  for (const r of set) {
    if (p === r || p.startsWith(r + path.sep)) return true;
  }
  return false;
}

/**
 * True when `vault` itself is a registered vault root (or lies inside one).
 * Enforces canonical containment so unregistered directories cannot be accessed
 * by passing arbitrary `args.vault` values over IPC.
 */
export function isAllowedVault(vault: string): boolean {
  if (!vault || !path.isAbsolute(vault)) return false;
  if (vault.split(/[\\/]/).includes("..")) return false;
  return under(canonical(vault), roots);
}

export function assertAllowedVault(vault: string): void {
  if (!isAllowedVault(vault)) {
    throw new Error("Vault path is not an opened vault");
  }
}

/**
 * True when `p` is a granted file or its canonical path lies strictly inside an
 * opened vault. Symlinks inside a vault that point outside the vault root are
 * rejected, and `..` segments are refused outright.
 */
export function isAllowedPath(p: string): boolean {
  if (!p || !path.isAbsolute(p)) return false;
  if (p.split(/[\\/]/).includes("..")) return false;
  const c = canonical(p);
  if (files.has(c)) return true;
  return under(c, roots);
}

export function assertAllowedPath(p: string, what = "Path"): void {
  if (!isAllowedPath(p)) {
    throw new Error(`${what} is outside the open vault and wasn't chosen in a file dialog`);
  }
}

/**
 * Seed allowed vault roots at main-process startup from persisted config
 * (~/.grimoire/RECENT_VAULTS.json and store_grimoire-store.json) so previously
 * opened vaults work immediately on launch without trusting renderer IPC.
 */
export function seedAllowedRootsFromConfig(configDir = path.join(os.homedir(), ".grimoire")): void {
  const tryReadJson = (file: string): unknown => {
    try {
      if (!fs.existsSync(file)) return null;
      return JSON.parse(fs.readFileSync(file, "utf-8"));
    } catch {
      return null;
    }
  };

  const recent = tryReadJson(path.join(configDir, "RECENT_VAULTS.json"));
  if (Array.isArray(recent)) {
    for (const entry of recent) {
      if (entry && typeof entry === "object" && typeof (entry as { path?: unknown }).path === "string") {
        allowRoot((entry as { path: string }).path);
      }
    }
  }

  const store = tryReadJson(path.join(configDir, "store_grimoire-store.json")) as {
    state?: { vaultPath?: unknown; recentVaults?: Array<{ path?: unknown }> };
  } | null;
  if (store?.state) {
    if (typeof store.state.vaultPath === "string") allowRoot(store.state.vaultPath);
    if (Array.isArray(store.state.recentVaults)) {
      for (const entry of store.state.recentVaults) {
        if (entry && typeof entry.path === "string") allowRoot(entry.path);
      }
    }
  }
}

/** Test hook. */
export function _resetPathRegistry(): void {
  roots.clear();
  files.clear();
  parentDirs.clear();
}
