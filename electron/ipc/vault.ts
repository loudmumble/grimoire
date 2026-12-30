import { ipcMain, BrowserWindow } from "electron";
import * as fs from "fs";
import * as fsp from "fs/promises";
import * as path from "path";
import * as os from "os";
import * as crypto from "crypto";
import { hasParentSegment } from "./pathSafety";
import { assertAllowedPath, assertAllowedVault } from "./pathRegistry";
import { extractNoteMeta, type NoteMeta } from "./noteMeta";
import { findBacklinkIndex, findUnlinkedMentionIndex, snippetAround } from "./linkScan";
import { captureSnapshot } from "./history";
import { enqueueFileWrite } from "./fileWriteLock";

// Rust NAPI bridge — used as fast, indexed search when available
interface RustBridgeInterface {
  rustSearchVault?(vault: string, query: string, caseSensitive: boolean, maxResults: number): SearchMatch[] | Promise<SearchMatch[]>;
  rustBuildSearchIndex?(vault: string): number | Promise<number>;
  rustInvalidateSearchIndex?(): void;
  rustListVaultFiles?(vault: string, allExtensions: boolean, showHiddenFolders: boolean, showHiddenFiles: boolean): Promise<string>;
  rustScanVaultMeta?(vault: string): Promise<string>;
}
let RustBridge: RustBridgeInterface | null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  RustBridge = require("../grimoire_rust.node");
} catch {
  RustBridge = null;
}

/** Swap the Rust module, or use the TypeScript code with null (for tests). */
export function setRustBridgeForTests(bridge: unknown): void {
  RustBridge = bridge as RustBridgeInterface | null;
}

/**
 * Called by the file watcher on any vault change. The Rust search index
 * caches the file list (previously for 5 minutes), so new or renamed notes
 * were invisible to search; this marks it stale instead (P1-2).
 */
export function invalidateSearchIndex(): void {
  try { RustBridge?.rustInvalidateSearchIndex?.(); } catch { /* older .node without the export */ }
}

/**
 * Durably write a file: data is written to a dot-prefixed temp file (ignored by
 * the file watcher), fsync'd to stable storage, then atomically renamed over the
 * destination, and the parent directory is fsync'd so the rename itself survives
 * a crash.
 */
export async function atomicWrite(full: string, data: string | Buffer): Promise<void> {
  const dir = path.dirname(full);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.grimoire-tmp-${process.pid}-${crypto.randomUUID()}`);
  let fh: fsp.FileHandle | null = null;
  try {
    fh = await fsp.open(tmp, "w");
    await fh.writeFile(data);
    await fh.sync();
  } catch (err) {
    if (fh) { await fh.close().catch(() => { /* already failing */ }); fh = null; }
    await fsp.unlink(tmp).catch(() => { /* temp may not exist */ });
    throw err;
  }
  await fh.close();
  await fsp.rename(tmp, full);
  // Best-effort directory fsync (not supported on every platform/FS).
  try {
    const dh = await fsp.open(dir, "r");
    try { await dh.sync(); } finally { await dh.close(); }
  } catch {
    // Directory fsync unsupported (e.g. Windows) — the rename is still atomic.
  }
}

const SKIP_DIRS_ALWAYS = [
  "node_modules", "target", "dist", "build", "__pycache__",
  "vendor", ".git",
];
const SKIP_DIRS_HIDDEN = [
  "node_modules", "target", "dist", "build", "__pycache__",
  "vendor", ".git", ".grimoire", ".obsidian", ".trash",
  ".cargo", ".rustup", "venv", ".venv", ".tox",
];
const MAX_VAULT_FILES = 1_000_000;

interface VaultEntry {
  path: string;
  name: string;
  content: string;
  modified: number;
  size: number;
  tags: string[];
  word_count: number;
  is_dir?: boolean;
}

interface SearchMatch {
  path: string;
  line_number: number;
  line_text: string;
  match_start: number;
  match_end: number;
}

/** Resolve a relative path within the vault, preventing traversal. */
/**
 * Vault-relative form of a path resolve() returned. resolve() may hand back
 * either the path as written under the vault or its canonical (symlink-free)
 * form, so compare against the matching form of the vault. Comparing a
 * non-canonical path against the canonical vault gave "../../vault/x.png"
 * when the vault itself sat behind a symlink.
 */
function vaultRelative(vault: string, full: string): string {
  const raw = path.resolve(vault);
  const base = full === raw || full.startsWith(raw + path.sep) ? raw : fs.realpathSync(vault);
  return path.relative(base, full).replace(/\\/g, "/");
}

export function resolve(vault: string, relative: string): string {
  if (!vault || !path.isAbsolute(vault)) throw new Error("Vault path must be absolute");
  assertAllowedVault(vault);
  if (hasParentSegment(relative)) throw new Error("Path must not contain '..' segments");

  const canonicalVault = fs.realpathSync(vault);
  let current = path.resolve(vault, relative);
  const MAX_SYMLINK_HOPS = 40;

  // Iteratively resolve symlink chains (including dangling links) relative to
  // each link's own directory until the destination stabilizes, then enforce
  // canonical vault containment.
  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop++) {
    let probe = current;
    const tail: string[] = [];
    let followedLink = false;

    while (true) {
      let lst: fs.Stats | null = null;
      try {
        lst = fs.lstatSync(probe);
      } catch {
        lst = null;
      }
      if (lst) {
        if (lst.isSymbolicLink()) {
          const target = fs.readlinkSync(probe);
          const resolvedTarget = path.resolve(path.dirname(probe), target);
          current = tail.length > 0 ? path.join(resolvedTarget, ...tail) : resolvedTarget;
          followedLink = true;
          break;
        }
        const real = fs.realpathSync(probe);
        current = tail.length > 0 ? path.join(real, ...tail) : real;
        break;
      }
      const parent = path.dirname(probe);
      if (parent === probe) break;
      tail.unshift(path.basename(probe));
      probe = parent;
    }

    if (!followedLink) {
      if (!current.startsWith(canonicalVault + path.sep) && current !== canonicalVault) {
        throw new Error("Path escapes vault root");
      }
      return current;
    }
  }

  throw new Error("Path escapes vault root");
}

function shouldSkipDir(name: string, depth: number, fullPath: string, showHidden: boolean): boolean {
  const lower = name.toLowerCase();
  if (!showHidden && name.startsWith(".")) return true;
  const skipList = showHidden ? SKIP_DIRS_ALWAYS : SKIP_DIRS_HIDDEN;
  if (skipList.includes(lower)) return true;
  // Skip nested git repos (depth > 1 keeps top-level vault sections)
  if (depth > 1) {
    try {
      const gitDir = path.join(fullPath, ".git");
      if (fs.statSync(gitDir).isDirectory()) return true;
    } catch { /* no .git */ }
  }
  return false;
}

function extractTags(raw: string): string[] {
  const tags: string[] = [];
  // Windows-edited notes use CRLF; the parser below splits on "\n" only.
  const content = raw.replace(/\r\n?/g, "\n");

  // YAML frontmatter tags
  if (content.startsWith("---\n")) {
    const endIdx = content.indexOf("\n---", 4);
    if (endIdx !== -1) {
      const fm = content.slice(4, endIdx);
      // tags: [a, b, c]
      const bracketLine = fm.split("\n").find((l) => l.trim().startsWith("tags:") && l.includes("["));
      if (bracketLine) {
        const start = bracketLine.indexOf("[");
        const end = bracketLine.indexOf("]");
        if (start !== -1 && end !== -1) {
          for (const tag of bracketLine.slice(start + 1, end).split(",")) {
            const t = tag.trim().replace(/['"]/g, "");
            if (t) tags.push(t);
          }
        }
      }
      // tags:\n  - foo
      let inTags = false;
      for (const line of fm.split("\n")) {
        if (line.trim().startsWith("tags:") && !line.includes("[")) { inTags = true; continue; }
        if (inTags) {
          const trimmed = line.trim();
          if (trimmed.startsWith("- ")) {
            const t = trimmed.slice(2).trim();
            if (t) tags.push(t);
          } else {
            inTags = false;
          }
        }
      }
    }
  }

  // Inline #tags (skip code blocks)
  let inCodeBlock = false;
  for (const line of content.split("\n")) {
    if (line.trim().startsWith("```")) { inCodeBlock = !inCodeBlock; continue; }
    if (inCodeBlock) continue;
    const matches = line.matchAll(/(?:^|\s)#([a-zA-Z0-9_\-/]+)/g);
    for (const m of matches) {
      if (!tags.includes(m[1])) tags.push(m[1]);
    }
  }
  return tags;
}

function countWords(content: string): number {
  let count = 0;
  let inCodeBlock = false;
  for (const line of content.split("\n")) {
    if (line.trim().startsWith("```")) { inCodeBlock = !inCodeBlock; continue; }
    if (inCodeBlock) continue;
    count += line.split(/\s+/).filter(Boolean).length;
  }
  return count;
}

export function registerVaultHandlers() {
  ipcMain.handle("list_vault_files", async (_event, args: { path: string; detectAllExtensions?: boolean; showHiddenFolders?: boolean; showHiddenFiles?: boolean }) => {
    const vaultRoot = args.path;
    assertAllowedVault(vaultRoot);
    if (!fs.existsSync(vaultRoot) || !fs.statSync(vaultRoot).isDirectory()) {
      throw new Error(`Not a directory: ${vaultRoot}`);
    }
    const allExt = args.detectAllExtensions ?? false;
    const hiddenDirs = args.showHiddenFolders ?? false;
    const hiddenFiles = args.showHiddenFiles ?? false;

    // The code below is the fallback; src-rust/src/commands/vault_scan.rs is
    // the same walk, several times faster. Edit both together.
    if (RustBridge?.rustListVaultFiles) {
      try {
        return JSON.parse(await RustBridge.rustListVaultFiles(vaultRoot, allExt, hiddenDirs, hiddenFiles)) as VaultEntry[];
      } catch (err) {
        console.warn("Rust file listing failed, falling back to JS:", err);
      }
    }

    const entries: VaultEntry[] = [];
    const dirs: VaultEntry[] = [];

    const seen = new Set<string>();
    // The same realpath as for links below: on Windows realpathSync keeps short
    // names (RUNNER~1), so a link back to the vault would not be recognised.
    try { seen.add(await fsp.realpath(vaultRoot)); } catch { seen.add(vaultRoot); }

    // Async to avoid blocking IPC thread
    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 12 || entries.length >= MAX_VAULT_FILES) return;
      let dirEntries: fs.Dirent[];
      try { dirEntries = await fsp.readdir(dir, { withFileTypes: true }); }
      catch { return; }

      const pendingFiles: { fullPath: string; name: string }[] = [];

      for (let i = 0; i < dirEntries.length; i++) {
        // Yield to event loop every 100 entries to prevent IPC thread blocking
        if (i > 0 && i % 100 === 0) await new Promise(r => setImmediate(r));

        const e = dirEntries[i];
        if (entries.length + pendingFiles.length >= MAX_VAULT_FILES) break;
        const fullPath = path.join(dir, e.name);

        // Follow symlinks: check what the link points to
        let isDir = e.isDirectory();
        let isFile = e.isFile();
        if (e.isSymbolicLink()) {
          try {
            const stat = await fsp.stat(fullPath);
            isDir = stat.isDirectory();
            isFile = stat.isFile();

            // Loop detection for symlinked directories
            if (isDir) {
              const real = await fsp.realpath(fullPath);
              if (seen.has(real)) continue;
              seen.add(real);
            }
          } catch { continue; }
        }

        if (isDir) {
          if (shouldSkipDir(e.name, depth, fullPath, hiddenDirs)) continue;
          const relative = path.relative(vaultRoot, fullPath).replace(/\\/g, "/");
          dirs.push({
            path: relative,
            name: e.name,
            content: "",
            modified: 0,
            size: 0,
            tags: [],
            word_count: 0,
            is_dir: true,
          });
          await walk(fullPath, depth + 1);
        } else if (isFile) {
          if (!hiddenFiles && e.name.startsWith(".")) continue;
          const fileExt = path.extname(e.name).toLowerCase();
          if (!allExt && fileExt !== ".md" && fileExt !== ".html" && fileExt !== ".htm") continue;
          pendingFiles.push({ fullPath, name: e.name });
        }
      }

      const STAT_BATCH = 32;
      for (let i = 0; i < pendingFiles.length; i += STAT_BATCH) {
        if (entries.length >= MAX_VAULT_FILES) break;
        const slice = pendingFiles.slice(i, i + STAT_BATCH);
        const batch = await Promise.all(
          slice.map(async (f): Promise<VaultEntry | null> => {
            try {
              const stat = await fsp.stat(f.fullPath);
              const relative = path.relative(vaultRoot, f.fullPath).replace(/\\/g, "/");
              return {
                path: relative,
                name: f.name,
                content: "",
                modified: Math.floor(stat.mtimeMs),
                size: stat.size,
                tags: [],
                word_count: 0,
              };
            } catch {
              return null;
            }
          }),
        );
        for (const item of batch) {
          if (item && entries.length < MAX_VAULT_FILES) entries.push(item);
        }
      }
    }
    await walk(vaultRoot, 0);

    entries.sort((a, b) => b.modified - a.modified || (a.path < b.path ? -1 : 1));
    if (entries.length > MAX_VAULT_FILES) {
      console.warn(`Vault has ${entries.length} files, showing ${MAX_VAULT_FILES} most recent.`);
      entries.length = MAX_VAULT_FILES;
    }

    return [...dirs, ...entries];
  });

  ipcMain.handle("read_file", async (_event, args: { vault: string; path: string; expectedExtensions?: string[] }) => {
    const full = resolve(args.vault, args.path);
    if (args.expectedExtensions && args.expectedExtensions.length > 0) {
      const lowerFull = full.toLowerCase();
      if (!args.expectedExtensions.some((ext) => lowerFull.endsWith(ext.toLowerCase()))) {
        throw new Error("Resolved file type does not match expected extension");
      }
    }
    return fsp.readFile(full, "utf-8");
  });

  // Read any file (absolute path OR vault-relative) as base64 — used for audio
  // transcription. Returns { base64, name } so the renderer can rebuild a Blob.
  ipcMain.handle("read_binary_file", async (_event, args: { path: string; vault?: string }) => {
    let full: string;
    if (path.isAbsolute(args.path)) {
      assertAllowedPath(args.path, "File");
      full = args.path;
    } else {
      full = resolve(args.vault ?? "", args.path);
    }
    const data = await fsp.readFile(full);
    return { base64: data.toString("base64"), name: path.basename(full) };
  });

  ipcMain.handle("write_file", async (_event, args: { vault: string; path: string; content: string }) => {
    const full = resolve(args.vault, args.path);
    await enqueueFileWrite(full, async () => {
      if (args.path.toLowerCase().endsWith(".md") && fs.existsSync(full)) {
        try {
          const existing = await fsp.readFile(full, "utf-8");
          if (existing !== args.content) {
            await captureSnapshot(args.vault, args.path, existing);
          }
        } catch {
          // best-effort local snapshot; never block saving
        }
      }
      await atomicWrite(full, args.content);
    });
  });

  ipcMain.handle("create_file_exclusive", async (_event, args: { vault: string; path: string; content: string }) => {
    const full = resolve(args.vault, args.path);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, args.content, { encoding: "utf-8", flag: "wx" });
  });

  ipcMain.handle("delete_file", async (_event, args: { vault: string; path: string }) => {
    const full = resolve(args.vault, args.path);
    await fsp.unlink(full);
  });

  ipcMain.handle("rename_file", async (_event, args: { vault: string; oldPath: string; newPath: string }) => {
    const oldFull = resolve(args.vault, args.oldPath);
    const newFull = resolve(args.vault, args.newPath);
    await fsp.mkdir(path.dirname(newFull), { recursive: true });
    await fsp.rename(oldFull, newFull);
  });

  // move_file is identical to rename_file
  ipcMain.handle("move_file", async (_event, args: { vault: string; oldPath: string; newPath: string }) => {
    const oldFull = resolve(args.vault, args.oldPath);
    const newFull = resolve(args.vault, args.newPath);
    await fsp.mkdir(path.dirname(newFull), { recursive: true });
    await fsp.rename(oldFull, newFull);
  });

  ipcMain.handle("create_folder", async (_event, args: { vault: string; path: string }) => {
    const full = resolve(args.vault, args.path);
    await fsp.mkdir(full, { recursive: true });
  });

  ipcMain.handle("rename_folder", async (_event, args: { vault: string; oldPath: string; newPath: string }) => {
    const oldFull = resolve(args.vault, args.oldPath);
    const newFull = resolve(args.vault, args.newPath);
    if (!fs.statSync(oldFull).isDirectory()) throw new Error(`Not a directory: ${args.oldPath}`);
    if (fs.existsSync(newFull)) throw new Error(`Target already exists: ${args.newPath}`);
    await fsp.mkdir(path.dirname(newFull), { recursive: true });
    await fsp.rename(oldFull, newFull);
  });

  // Copy a folder (recursively, every file type) to `newPath`. Returns the
  // path actually used: "Folder copy", "Folder copy 2", … when taken.
  ipcMain.handle("copy_folder", async (_event, args: { vault: string; path: string; newPath?: string }) => {
    const srcFull = resolve(args.vault, args.path);
    if (!fs.statSync(srcFull).isDirectory()) throw new Error(`Not a directory: ${args.path}`);
    const base = args.newPath || `${args.path} copy`;
    let rel = base;
    for (let n = 2; fs.existsSync(resolve(args.vault, rel)); n++) rel = `${base} ${n}`;
    const destFull = resolve(args.vault, rel);
    if (destFull.startsWith(srcFull + path.sep)) throw new Error("Can't copy a folder into itself");
    // Don't follow symlinks out of the vault: copy links as links.
    await fsp.cp(srcFull, destFull, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    invalidateSearchIndex();
    return rel;
  });

  ipcMain.handle("delete_folder", async (_event, args: { vault: string; path: string }) => {
    const full = resolve(args.vault, args.path);
    if (!fs.statSync(full).isDirectory()) throw new Error(`Not a directory: ${args.path}`);
    const children = await fsp.readdir(full);
    if (children.length > 0) throw new Error("Folder is not empty. Move or delete its contents first.");
    await fsp.rmdir(full);
  });

  ipcMain.handle("list_vault_folders", async (_event, args: { path: string; showHiddenFolders?: boolean }) => {
    const vaultRoot = args.path;
    assertAllowedVault(vaultRoot);
    const showHidden = !!args.showHiddenFolders;
    const folders: string[] = [""];
    const seen = new Set<string>();
    const canonicalVault = await fsp.realpath(vaultRoot).catch(() => path.resolve(vaultRoot));
    seen.add(canonicalVault);
    let sinceYield = 0;

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 12) return;
      let dirEntries: fs.Dirent[];
      try { dirEntries = await fsp.readdir(dir, { withFileTypes: true }); }
      catch { return; }
      for (const e of dirEntries) {
        if (++sinceYield >= 100) { sinceYield = 0; await new Promise((r) => setImmediate(r)); }
        const fullPath = path.join(dir, e.name);
        let isDir = e.isDirectory();
        if (e.isSymbolicLink()) {
          try {
            const stat = await fsp.stat(fullPath);
            isDir = stat.isDirectory();
            if (isDir) {
              const real = await fsp.realpath(fullPath);
              if (!real.startsWith(canonicalVault + path.sep) && real !== canonicalVault) continue;
              if (seen.has(real)) continue;
              seen.add(real);
            }
          } catch { continue; }
        }
        if (!isDir) continue;
        if (shouldSkipDir(e.name, depth, fullPath, showHidden)) continue;
        const relative = path.relative(vaultRoot, fullPath).replace(/\\/g, "/");
        folders.push(relative);
        await walk(fullPath, depth + 1);
      }
    }
    await walk(vaultRoot, 0);
    folders.sort();
    return folders;
  });

  ipcMain.handle("warm_search_index", async (_event, args: { vault: string }) => {
    assertAllowedVault(args.vault);
    if (RustBridge?.rustBuildSearchIndex) {
      try {
        return await RustBridge.rustBuildSearchIndex(args.vault);
      } catch {
        return 0;
      }
    }
    return 0;
  });

  ipcMain.handle("search_vault", async (_event, args: {
    vault: string; query: string; caseSensitive?: boolean; maxResults?: number; regex?: boolean;
  }) => {
    assertAllowedVault(args.vault);
    if (!args.query) return [];
    const cs = args.caseSensitive ?? false;
    const max = args.maxResults ?? 500;

    // Regex mode: the Rust engine matches literals only, so regex searches run
    // in JS. They used to be sent to Rust as a literal string, so a pattern
    // like `foo.*bar` matched nothing (P1-3).
    let re: RegExp | null = null;
    if (args.regex) {
      try { re = new RegExp(args.query, cs ? "g" : "gi"); }
      catch (err) { throw new Error(`Invalid regular expression: ${err instanceof Error ? err.message : String(err)}`); }
    }

    if (!re && RustBridge && RustBridge.rustSearchVault) {
      try {
        const results = await RustBridge.rustSearchVault(args.vault, args.query, cs, max);
        if (Array.isArray(results)) return results;
      } catch (err) {
        console.warn("Rust search failed, falling back to async JS:", err);
      }
    }

    const vaultRoot = args.vault;
    const queryLower = cs ? args.query : args.query.toLowerCase();
    const results: SearchMatch[] = [];
    const seen = new Set<string>();
    try { seen.add(await fsp.realpath(vaultRoot)); } catch { seen.add(vaultRoot); }

    function scanLines(relative: string, content: string) {
      // Fast whole-file pre-check avoids allocating a lines[] array for non-matching files.
      if (!re && !(cs ? content : content.toLowerCase()).includes(queryLower)) return;
      const lines = content.split("\n");
      for (let i = 0; i < lines.length && results.length < max; i++) {
        const line = lines[i].replace(/\r$/, "");
        if (re) {
          re.lastIndex = 0;
          let m: RegExpExecArray | null;
          while (results.length < max && (m = re.exec(line)) !== null) {
            if (m[0].length === 0) { re.lastIndex++; continue; } // skip empty matches
            results.push({ path: relative, line_number: i + 1, line_text: line, match_start: m.index, match_end: m.index + m[0].length });
          }
        } else {
          const hay = cs ? line : line.toLowerCase();
          let start = 0;
          while (results.length < max) {
            const pos = hay.indexOf(queryLower, start);
            if (pos === -1) break;
            results.push({ path: relative, line_number: i + 1, line_text: line, match_start: pos, match_end: pos + queryLower.length });
            start = pos + Math.max(1, queryLower.length);
          }
        }
      }
    }

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 12 || results.length >= max) return;
      let dirEntries: fs.Dirent[];
      try { dirEntries = await fsp.readdir(dir, { withFileTypes: true }); }
      catch { return; }
      for (const e of dirEntries) {
        if (results.length >= max) break;
        const fullPath = path.join(dir, e.name);
        let isDir = e.isDirectory();
        let isFile = e.isFile();
        if (e.isSymbolicLink()) {
          try {
            const stat = await fsp.stat(fullPath);
            isDir = stat.isDirectory();
            isFile = stat.isFile();
            if (isDir) {
              const real = await fsp.realpath(fullPath);
              if (seen.has(real)) continue;
              seen.add(real);
            }
          } catch { continue; }
        }

        if (isDir) {
          if (shouldSkipDir(e.name, depth, fullPath, false)) continue;
          await walk(fullPath, depth + 1);
        } else if (isFile) {
          if (e.name.startsWith(".")) continue;
          const ext = path.extname(e.name).toLowerCase().slice(1);
          const textExts = ["md", "txt", "markdown", "org", "rst", "html", "json", "yaml", "yml", "toml"];
          if (!textExts.includes(ext)) continue;
          let content: string;
          try { content = await fsp.readFile(fullPath, "utf-8"); } catch { continue; }
          scanLines(path.relative(vaultRoot, fullPath).replace(/\\/g, "/"), content);
        }
      }
    }
    await walk(vaultRoot, 0);
    return results;
  });

  // Find notes that mention `title` in plain text but do NOT yet link it.
  // Masks wikilinks + code so only genuine unlinked mentions match. Scans the
  // filesystem because note content is lazy-loaded (not in the renderer).
  ipcMain.handle("find_unlinked_mentions", async (_event, args: {
    vault: string; title: string; excludePath?: string; maxResults?: number;
  }) => {
    assertAllowedVault(args.vault);
    const title = (args.title || "").trim();
    if (title.length < 3) return [];
    const max = args.maxResults ?? 200;
    const out: { path: string; snippet: string }[] = [];
    const seen = new Set<string>();
    try { seen.add(await fsp.realpath(args.vault)); } catch { seen.add(args.vault); }

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 12 || out.length >= max) return;
      let entries: fs.Dirent[];
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (out.length >= max) break;
        const fullPath = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (shouldSkipDir(e.name, depth, fullPath, false)) continue;
          try {
            const real = await fsp.realpath(fullPath);
            if (seen.has(real)) continue;
            seen.add(real);
          } catch { continue; }
          await walk(fullPath, depth + 1);
        } else if (e.isFile()) {
          if (!e.name.toLowerCase().endsWith(".md")) continue;
          const relative = path.relative(args.vault, fullPath).replace(/\\/g, "/");
          if (relative === args.excludePath) continue;
          let content: string;
          try { content = await fsp.readFile(fullPath, "utf-8"); } catch { continue; }
          const idx = findUnlinkedMentionIndex(content, title);
          if (idx === -1) continue;
          out.push({ path: relative, snippet: snippetAround(content, idx, title.length) });
        }
      }
    }
    await walk(args.vault, 0);
    return out;
  });

  // Find notes that LINK to `title` via a wikilink ([[Title]], [[Title|alias]],
  // [[Title#section]]). Filesystem scan because note content is lazy-loaded, so
  // the in-renderer notes[].content is empty for never-opened notes.
  ipcMain.handle("find_backlinks", async (_event, args: {
    vault: string; title: string; excludePath?: string; maxResults?: number;
  }) => {
    assertAllowedVault(args.vault);
    const title = (args.title || "").trim().toLowerCase();
    if (!title) return [];
    const max = args.maxResults ?? 1000;
    const out: { path: string; snippet: string }[] = [];
    const seen = new Set<string>();
    try { seen.add(await fsp.realpath(args.vault)); } catch { seen.add(args.vault); }

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 12 || out.length >= max) return;
      let entries: fs.Dirent[];
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (out.length >= max) break;
        const fullPath = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (shouldSkipDir(e.name, depth, fullPath, false)) continue;
          try {
            const real = await fsp.realpath(fullPath);
            if (seen.has(real)) continue;
            seen.add(real);
          } catch { continue; }
          await walk(fullPath, depth + 1);
        } else if (e.isFile()) {
          if (!e.name.toLowerCase().endsWith(".md")) continue;
          const relative = path.relative(args.vault, fullPath).replace(/\\/g, "/");
          if (relative === args.excludePath) continue;
          let content: string;
          try { content = await fsp.readFile(fullPath, "utf-8"); } catch { continue; }
          // excludePath is the target note's own path, so [[folder/Note]]
          // links can be checked against where the note really lives.
          const matchIdx = findBacklinkIndex(content, title, args.excludePath);
          if (matchIdx === -1) continue;
          out.push({ path: relative, snippet: snippetAround(content, matchIdx, 40) });
        }
      }
    }
    await walk(args.vault, 0);
    return out;
  });

  // Every .md file that may contain a wikilink to any of `refs` ([[ref]],
  // [[ref#h]], [[ref^b]], [[ref|alias]], ![[ref]]), case-insensitive, with NO
  // result cap. Used by rename link-updating: the previous search_vault-based
  // lookup only read 200 files, so links elsewhere were left broken (P0-4).
  ipcMain.handle("find_link_candidates", async (_event, args: { vault: string; refs: string[] }) => {
    assertAllowedVault(args.vault);
    const needles = (args.refs || []).map((r) => "[[" + r.toLowerCase()).filter((n) => n.length > 2);
    if (needles.length === 0) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    try { seen.add(await fsp.realpath(args.vault)); } catch { seen.add(args.vault); }

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 12) return;
      let entries: fs.Dirent[];
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const fullPath = path.join(dir, e.name);
        let isDir = e.isDirectory();
        let isFile = e.isFile();
        if (e.isSymbolicLink()) {
          try {
            const st = await fsp.stat(fullPath);
            isDir = st.isDirectory();
            isFile = st.isFile();
          } catch { continue; }
        }
        if (isDir) {
          if (shouldSkipDir(e.name, depth, fullPath, false)) continue;
          try {
            const real = await fsp.realpath(fullPath);
            if (seen.has(real)) continue;
            seen.add(real);
          } catch { continue; }
          await walk(fullPath, depth + 1);
        } else if (isFile && e.name.toLowerCase().endsWith(".md")) {
          let content: string;
          try { content = (await fsp.readFile(fullPath, "utf-8")).toLowerCase(); } catch { continue; }
          if (needles.some((n) => content.includes(n))) {
            out.push(path.relative(args.vault, fullPath).replace(/\\/g, "/"));
          }
        }
      }
    }
    await walk(args.vault, 0);
    return out;
  });

  // Full metadata for every .md note: tags (frontmatter + inline), tasks,
  // wikilinks, frontmatter, status, word count, snippet. Reads WHOLE files
  // (the old scan_vault_tags read only 64 KB) and is async so a large vault
  // doesn't block the main process. Vault-wide panels use this because note
  // text is lazy-loaded (P1-1).
  ipcMain.handle("scan_vault_meta", async (_event, args: { vault: string }) => {
    const vaultRoot = args.vault;
    assertAllowedVault(vaultRoot);

    // Same split as list_vault_files: Rust first, the code below as fallback.
    if (RustBridge?.rustScanVaultMeta) {
      try {
        return JSON.parse(await RustBridge.rustScanVaultMeta(vaultRoot)) as [string, NoteMeta][];
      } catch (err) {
        console.warn("Rust metadata scan failed, falling back to JS:", err);
      }
    }

    const files: Array<{ fullPath: string; relPath: string }> = [];
    const seen = new Set<string>();
    try { seen.add(await fsp.realpath(vaultRoot)); } catch { seen.add(vaultRoot); }

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 12) return;
      let entries: fs.Dirent[];
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const fullPath = path.join(dir, e.name);
        let isDir = e.isDirectory();
        let isFile = e.isFile();
        if (e.isSymbolicLink()) {
          try {
            const st = await fsp.stat(fullPath);
            isDir = st.isDirectory();
            isFile = st.isFile();
          } catch { continue; }
        }
        if (isDir) {
          if (shouldSkipDir(e.name, depth, fullPath, false)) continue;
          try {
            const real = await fsp.realpath(fullPath);
            if (seen.has(real)) continue;
            seen.add(real);
          } catch { continue; }
          await walk(fullPath, depth + 1);
        } else if (isFile && e.name.toLowerCase().endsWith(".md") && !e.name.startsWith(".")) {
          files.push({ fullPath, relPath: path.relative(vaultRoot, fullPath).replace(/\\/g, "/") });
        }
      }
    }
    await walk(vaultRoot, 0);

    const results: [string, NoteMeta][] = [];
    const BATCH = 24;
    for (let i = 0; i < files.length; i += BATCH) {
      const slice = files.slice(i, i + BATCH);
      const batchRes = await Promise.all(
        slice.map(async (f): Promise<[string, NoteMeta] | null> => {
          try {
            const content = await fsp.readFile(f.fullPath, "utf-8");
            return [f.relPath, extractNoteMeta(content)];
          } catch {
            return null;
          }
        }),
      );
      for (const r of batchRes) {
        if (r) results.push(r);
      }
      await new Promise((r) => setImmediate(r));
    }
    return results;
  });

  ipcMain.handle("scan_vault_tags", async (_event, args: { path: string }) => {
    const vaultRoot = args.path;
    assertAllowedVault(vaultRoot);
    const results: [string, string[], number][] = [];
    const seen = new Set<string>();
    try { seen.add(fs.realpathSync(vaultRoot)); } catch { seen.add(vaultRoot); }

    function walk(dir: string, depth: number) {
      if (depth > 12) return;
      let dirEntries: fs.Dirent[];
      try { dirEntries = fs.readdirSync(dir, { withFileTypes: true }); }
      catch { return; }
      for (const e of dirEntries) {
        const fullPath = path.join(dir, e.name);
        let isDir = e.isDirectory();
        let isFile = e.isFile();
        if (e.isSymbolicLink()) {
          try {
            const stat = fs.statSync(fullPath);
            isDir = stat.isDirectory();
            isFile = stat.isFile();
            if (isDir) {
              const real = fs.realpathSync(fullPath);
              if (seen.has(real)) continue;
              seen.add(real);
            }
          } catch { continue; }
        }

        if (isDir) {
          if (shouldSkipDir(e.name, depth, fullPath, false)) continue;
          walk(fullPath, depth + 1);
        } else if (isFile && path.extname(e.name).toLowerCase() === ".md") {
          if (e.name.startsWith(".")) continue;
          // Whole file: tags at the end of a long note were missed when only
          // the first 64 KB was read.
          let content: string;
          try { content = fs.readFileSync(fullPath, "utf-8"); } catch { continue; }
          const tags = extractTags(content);
          const wc = countWords(content);
          const relative = path.relative(vaultRoot, fullPath).replace(/\\/g, "/");
          if (tags.length > 0 || wc > 0) {
            results.push([relative, tags, wc]);
          }
        }
      }
    }
    walk(vaultRoot, 0);
    return results;
  });

  ipcMain.handle("read_file_metadata", async (_event, args: { vault: string; path: string }) => {
    const full = resolve(args.vault, args.path);
    const content = await fsp.readFile(full, "utf-8");
    const tags = extractTags(content);
    const wc = countWords(content);
    const stat = await fsp.stat(full);
    return {
      path: args.path,
      name: path.basename(full),
      content: "",
      modified: Math.floor(stat.mtimeMs),
      size: stat.size,
      tags,
      word_count: wc,
    };
  });

  ipcMain.handle("list_plugins", async (_event, args: { vault: string }) => {
    assertAllowedVault(args.vault);
    const pluginDir = path.join(args.vault, ".grimoire", "plugins");
    try {
      const files = await fsp.readdir(pluginDir);
      return files.filter((f) => f.endsWith(".js")).sort();
    } catch { return []; }
  });

  ipcMain.handle("list_snippets", async (_event, args: { vault: string }) => {
    assertAllowedVault(args.vault);
    const snippetDir = path.join(args.vault, ".grimoire", "snippets");
    try {
      const files = await fsp.readdir(snippetDir);
      const snippets: { name: string; css: string }[] = [];
      for (const f of files.filter((f) => f.endsWith(".css")).sort()) {
        const css = await fsp.readFile(path.join(snippetDir, f), "utf-8");
        snippets.push({ name: f, css });
      }
      return snippets;
    } catch { return []; }
  });

  ipcMain.handle("write_absolute_file", async (_event, args: { path: string; content: string }) => {
    if (!path.isAbsolute(args.path)) throw new Error("write_absolute_file requires an absolute path");
    if (hasParentSegment(args.path)) throw new Error("Path must not contain '..' segments");
    assertAllowedPath(args.path, "Export target");
    await atomicWrite(args.path, args.content);
  });

  ipcMain.handle("copy_file_to_vault", async (_event, args: { src: string; vault: string; destRelative: string }) => {
    if (!path.isAbsolute(args.src)) throw new Error("Source must be absolute");
    if (hasParentSegment(args.src)) throw new Error("Source must not contain '..'");
    assertAllowedPath(args.src, "Source file");
    const destFull = resolve(args.vault, args.destRelative);
    await fsp.mkdir(path.dirname(destFull), { recursive: true });
    let finalDest = destFull;
    if (fs.existsSync(destFull)) {
      const ext = path.extname(destFull);
      const stem = path.basename(destFull, ext);
      const dir = path.dirname(destFull);
      let n = 1;
      while (fs.existsSync(finalDest)) {
        finalDest = path.join(dir, `${stem}-${n}${ext}`);
        n++;
      }
    }
    await fsp.copyFile(args.src, finalDest);
    return vaultRelative(args.vault, finalDest);
  });

  ipcMain.handle("write_binary_to_vault", async (_event, args: { vault: string; destRelative: string; base64Data: string }) => {
    const destFull = resolve(args.vault, args.destRelative);
    await fsp.mkdir(path.dirname(destFull), { recursive: true });
    let finalDest = destFull;
    if (fs.existsSync(destFull)) {
      const ext = path.extname(destFull);
      const stem = path.basename(destFull, ext);
      const dir = path.dirname(destFull);
      let n = 1;
      while (fs.existsSync(finalDest)) {
        finalDest = path.join(dir, `${stem}-${n}${ext}`);
        n++;
      }
    }
    const bytes = Buffer.from(args.base64Data, "base64");
    await atomicWrite(finalDest, bytes);
    return vaultRelative(args.vault, finalDest);
  });

  ipcMain.handle("export_pdf", async (_event, args: {
    htmlContent: string;
    outputPath: string;
    pageSize?: string;
    landscape?: boolean;
    marginType?: string;
    marginTop?: number;
    marginBottom?: number;
    marginLeft?: number;
    marginRight?: number;
    scale?: number;
  }) => {
    if (!path.isAbsolute(args.outputPath)) throw new Error("Output path must be absolute");
    if (hasParentSegment(args.outputPath)) throw new Error("Output path must not contain '..'");
    assertAllowedPath(args.outputPath, "PDF output path");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-pdf-"));
    const tmpHtml = path.join(tmpDir, "export.html");
    fs.writeFileSync(tmpHtml, args.htmlContent, { encoding: "utf-8", mode: 0o600 });

    const win = new BrowserWindow({
      width: 800,
      height: 600,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        javascript: false,
        webSecurity: true,
      },
    });
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    try {
      const loadPromise = new Promise<void>((resolveLoad) => {
        win.webContents.once("did-finish-load", () => resolveLoad());
      });
      await win.loadFile(tmpHtml);
      await Promise.race([loadPromise, new Promise((r) => setTimeout(r, 3000))]);
      await new Promise((r) => setTimeout(r, 250));

      const margins: Record<string, unknown> = {
        marginType: args.marginType || "default",
      };
      if (args.marginType === "custom") {
        const toInches = (px: number | undefined) => Math.min(Math.max((px ?? 36) / 96, 0), 4);
        margins.top = toInches(args.marginTop);
        margins.bottom = toInches(args.marginBottom);
        margins.left = toInches(args.marginLeft);
        margins.right = toInches(args.marginRight);
      }

      const validPageSizes = ["A4", "A3", "Letter", "Legal", "Tabloid", "A5", "A6"] as const;
      type NamedPageSize = typeof validPageSizes[number];
      const pageSize: NamedPageSize | { width: number; height: number } =
        args.pageSize === "Ledger"
          ? { width: 17, height: 11 }
          : validPageSizes.includes(args.pageSize as NamedPageSize)
            ? (args.pageSize as NamedPageSize)
            : "A4";

      const pdfData = await win.webContents.printToPDF({
        pageSize,
        landscape: args.landscape ?? false,
        printBackground: true,
        scale: (args.scale ?? 100) / 100,
        margins,
      });

      fs.writeFileSync(args.outputPath, pdfData);
      return args.outputPath;
    } finally {
      win.destroy();
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* temp cleanup */ }
    }
  });
}
