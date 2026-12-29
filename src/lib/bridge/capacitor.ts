/**
 * Capacitor bridge — implements IBridge using Capacitor plugins for Android.
 * Handles all vault file operations, system interactions, and stubs for
 * git/AI features that will be implemented in later phases.
 */

import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { App } from "@capacitor/app";
import { Share } from "@capacitor/share";
import type { IBridge, DialogOpenOpts, DialogSaveOpts, BridgeWindow, WatchOpts } from "./types";
import {
  MobileSearchIndex, SEARCH_TEXT_EXTS, SEARCH_SKIP_DIRS, MAX_FILE_SIZE_FOR_SEARCH,
  type SearchFs, type SearchFileMeta,
} from "./mobileSearch";
import { indexVault, getIndexStats, semanticSearch, hybridRagSearch } from "./mobileEmbeddings";
import { extractNoteMeta, type NoteMeta } from "@/lib/noteMeta";
import { findBacklinkIndex, findUnlinkedMentionIndex, snippetAround, type LinkHit } from "@/lib/linkScan";

// ─── Constants (match Electron backend) ─────────────────────────────────────

const SKIP_DIRS = new Set([
  "node_modules", "target", "dist", "build", "__pycache__",
  ".cargo", ".rustup", "vendor", "venv", ".venv", ".tox",
]);
const MAX_VAULT_FILES = 1_000_000;
const MAX_DEPTH = 8;
const DEFAULT_VAULT_DIR = "Grimoire";

// Vault file I/O targets the real shared-storage root (/storage/emulated/0),
// reached via the MANAGE_EXTERNAL_STORAGE permission. Directory.External maps to
// the app-PRIVATE dir (Android/data/<pkg>/files) which other apps (Syncthing/Grip)
// cannot write into on Android 11+, so a synced vault was invisible there.
const VAULT_DIR = Directory.ExternalStorage;

// ─── Types (match Electron backend) ─────────────────────────────────────────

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

// ─── Utility functions ──────────────────────────────────────────────────────

function joinPath(...parts: string[]): string {
  return parts
    .filter(Boolean)
    .join("/")
    .replace(/\/+/g, "/");
}

function basename(p: string): string {
  const parts = p.split("/").filter(Boolean);
  return parts[parts.length - 1] || "";
}

function dirname(p: string): string {
  const parts = p.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function extname(p: string): string {
  const name = basename(p);
  const dotIdx = name.lastIndexOf(".");
  if (dotIdx <= 0) return "";
  return name.slice(dotIdx);
}

function relativePath(from: string, to: string): string {
  // Simple relative: strip the from prefix from to
  const fromNorm = from.replace(/\/+$/, "") + "/";
  if (to.startsWith(fromNorm)) return to.slice(fromNorm.length);
  return to;
}

/** True only for a real ".." path segment ("Wait... what.md" is a valid name). */
function hasParentSegment(p: string): boolean {
  return p.split(/[\\/]/).some((seg) => seg === "..");
}

function validatePath(relative: string): void {
  if (hasParentSegment(relative)) {
    throw new Error("Path must not contain '..' segments");
  }
}

function shouldSkipDir(name: string, showHidden = false): boolean {
  if (!showHidden && name.startsWith(".")) return true;
  if (SKIP_DIRS.has(name.toLowerCase())) return true;
  return false;
}

function extractTags(raw: string): string[] {
  const tags: string[] = [];
  const content = raw.replace(/\r\n?/g, "\n"); // CRLF notes

  // YAML frontmatter tags
  if (content.startsWith("---\n")) {
    const endIdx = content.indexOf("\n---", 4);
    if (endIdx !== -1) {
      const fm = content.slice(4, endIdx);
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

// ─── Vault operations ───────────────────────────────────────────────────────

async function listVaultFiles(args: Record<string, unknown>): Promise<VaultEntry[]> {
  const vaultRoot = args.path as string;
  validatePath(vaultRoot);
  const allExt = (args.detectAllExtensions as boolean) ?? false;
  const showHiddenFolders = (args.showHiddenFolders as boolean) ?? false;
  const showHiddenFiles = (args.showHiddenFiles as boolean) ?? false;
  const entries: VaultEntry[] = [];
  const dirs: VaultEntry[] = [];

  async function walk(dir: string, depth: number) {
    if (depth > MAX_DEPTH || entries.length >= MAX_VAULT_FILES) return;
    try {
      const result = await Filesystem.readdir({ path: dir, directory: VAULT_DIR });
      for (const file of result.files) {
        if (entries.length >= MAX_VAULT_FILES) break;
        const fullPath = joinPath(dir, file.name);

        if (file.type === "directory") {
          if (shouldSkipDir(file.name, showHiddenFolders)) continue;
          const relative = relativePath(vaultRoot, fullPath);
          dirs.push({
            path: relative,
            name: file.name,
            content: "",
            modified: 0,
            size: 0,
            tags: [],
            word_count: 0,
            is_dir: true,
          });
          await walk(fullPath, depth + 1);
        } else {
          if (!showHiddenFiles && file.name.startsWith(".")) continue;
          const fileExt = extname(file.name).toLowerCase();
          if (!allExt && fileExt !== ".md" && fileExt !== ".html" && fileExt !== ".htm") continue;
          const relative = relativePath(vaultRoot, fullPath);
          entries.push({
            path: relative,
            name: file.name,
            content: "",
            modified: file.mtime ? new Date(file.mtime).getTime() : 0,
            size: file.size ?? 0,
            tags: [],
            word_count: 0,
          });
        }
      }
    } catch (err) {
      // Directory doesn't exist or is unreadable — skip it, but log so a
      // device-specific read failure (e.g. storage permission) is diagnosable
      // in logcat instead of a silently empty vault.
      console.warn(`CapacitorBridge: cannot read dir "${dir}":`, err);
    }
  }

  await walk(vaultRoot, 0);
  entries.sort((a, b) => b.modified - a.modified);
  if (entries.length > MAX_VAULT_FILES) entries.length = MAX_VAULT_FILES;
  return [...dirs, ...entries];
}

async function readFile(args: Record<string, unknown>): Promise<string> {
  const vault = args.vault as string;
  const filePath = args.path as string;
  validatePath(filePath);
  const result = await Filesystem.readFile({
    path: joinPath(vault, filePath),
    directory: VAULT_DIR,
    encoding: Encoding.UTF8,
  });
  return result.data as string;
}

async function writeFile(args: Record<string, unknown>): Promise<void> {
  const vault = args.vault as string;
  const filePath = args.path as string;
  const content = args.content as string;
  validatePath(filePath);
  await Filesystem.writeFile({
    path: joinPath(vault, filePath),
    data: content,
    directory: VAULT_DIR,
    encoding: Encoding.UTF8,
    recursive: true,
  });
}

async function createFileExclusive(args: Record<string, unknown>): Promise<void> {
  const vault = args.vault as string;
  const filePath = args.path as string;
  const content = args.content as string;
  validatePath(filePath);
  const fullPath = joinPath(vault, filePath);
  let exists = false;
  try {
    await Filesystem.stat({ path: fullPath, directory: VAULT_DIR });
    exists = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = (err as { code?: string } | null)?.code;
    if (code === "ENOENT" || /not exist|no such file|not found|ENOENT/i.test(msg)) {
      exists = false;
    } else {
      throw err;
    }
  }
  if (exists) {
    const err = new Error(`EEXIST: file already exists: ${filePath}`) as Error & { code?: string };
    err.code = "EEXIST";
    throw err;
  }
  await Filesystem.writeFile({
    path: fullPath,
    data: content,
    directory: VAULT_DIR,
    encoding: Encoding.UTF8,
    recursive: true,
  });
}

async function deleteFile(args: Record<string, unknown>): Promise<void> {
  const vault = args.vault as string;
  const filePath = args.path as string;
  validatePath(filePath);
  await Filesystem.deleteFile({
    path: joinPath(vault, filePath),
    directory: VAULT_DIR,
  });
}

async function renameFile(args: Record<string, unknown>): Promise<void> {
  const vault = args.vault as string;
  const oldPath = args.oldPath as string;
  const newPath = args.newPath as string;
  validatePath(oldPath);
  validatePath(newPath);
  await Filesystem.rename({
    from: joinPath(vault, oldPath),
    to: joinPath(vault, newPath),
    directory: VAULT_DIR,
    toDirectory: VAULT_DIR,
  });
}

async function createFolder(args: Record<string, unknown>): Promise<void> {
  const vault = args.vault as string;
  const folderPath = args.path as string;
  validatePath(folderPath);
  await Filesystem.mkdir({
    path: joinPath(vault, folderPath),
    directory: VAULT_DIR,
    recursive: true,
  });
}

async function renameFolder(args: Record<string, unknown>): Promise<void> {
  return renameFile(args);
}

// Recursive folder copy; returns the vault-relative path used.
async function copyFolder(args: Record<string, unknown>): Promise<string> {
  const vault = args.vault as string;
  const src = args.path as string;
  validatePath(src);
  const base = (args.newPath as string) || `${src} copy`;
  validatePath(base);
  let rel = base;
  for (let n = 2; ; n++) {
    try { await Filesystem.stat({ path: joinPath(vault, rel), directory: VAULT_DIR }); } catch { break; }
    rel = `${base} ${n}`;
  }
  if ((rel + "/").startsWith(src + "/")) throw new Error("Can't copy a folder into itself");
  async function copyDir(from: string, to: string) {
    await Filesystem.mkdir({ path: joinPath(vault, to), directory: VAULT_DIR, recursive: true });
    const { files } = await Filesystem.readdir({ path: joinPath(vault, from), directory: VAULT_DIR });
    for (const f of files) {
      const a = joinPath(from, f.name);
      const b = joinPath(to, f.name);
      if (f.type === "directory") await copyDir(a, b);
      else await Filesystem.copy({ from: joinPath(vault, a), to: joinPath(vault, b), directory: VAULT_DIR, toDirectory: VAULT_DIR });
    }
  }
  await copyDir(src, rel);
  return rel;
}

async function deleteFolder(args: Record<string, unknown>): Promise<void> {
  const vault = args.vault as string;
  const folderPath = args.path as string;
  validatePath(folderPath);
  const result = await Filesystem.readdir({
    path: joinPath(vault, folderPath),
    directory: VAULT_DIR,
  });
  if (result.files.length > 0) {
    throw new Error("Folder is not empty. Move or delete its contents first.");
  }
  await Filesystem.rmdir({
    path: joinPath(vault, folderPath),
    directory: VAULT_DIR,
  });
}

async function listVaultFolders(args: Record<string, unknown>): Promise<string[]> {
  const vaultRoot = args.path as string;
  const showHidden = !!args.showHiddenFolders;
  const folders: string[] = [""];

  async function walk(dir: string, depth: number) {
    if (depth > MAX_DEPTH) return;
    try {
      const result = await Filesystem.readdir({ path: dir, directory: VAULT_DIR });
      for (const file of result.files) {
        if (file.type !== "directory") continue;
        if (shouldSkipDir(file.name, showHidden)) continue;
        const fullPath = joinPath(dir, file.name);
        const relative = relativePath(vaultRoot, fullPath);
        folders.push(relative);
        await walk(fullPath, depth + 1);
      }
    } catch { /* skip */ }
  }

  await walk(vaultRoot, 0);
  folders.sort();
  return folders;
}

// Two-phase fuzzy search — TS port of the Rust engine so mobile results rank
// identically to desktop. Index walk is shared with the engine via SearchFs.
const capacitorSearchFs: SearchFs = {
  async listFiles(vault: string): Promise<SearchFileMeta[]> {
    const files: SearchFileMeta[] = [];
    async function walk(dir: string, depth: number) {
      if (depth > MAX_DEPTH) return;
      try {
        const dirResult = await Filesystem.readdir({ path: dir, directory: VAULT_DIR });
        for (const file of dirResult.files) {
          const fullPath = joinPath(dir, file.name);
          if (file.type === "directory") {
            if (shouldSkipDir(file.name) || SEARCH_SKIP_DIRS.has(file.name.toLowerCase())) continue;
            await walk(fullPath, depth + 1);
          } else {
            if (file.name.startsWith(".")) continue;
            const ext = extname(file.name).toLowerCase().slice(1);
            if (!SEARCH_TEXT_EXTS.has(ext)) continue;
            if (file.size > MAX_FILE_SIZE_FOR_SEARCH) continue;
            files.push({
              relative: relativePath(vault, fullPath),
              fullPath,
              size: file.size,
            });
          }
        }
      } catch { /* unreadable dir */ }
    }
    await walk(vault, 0);
    return files;
  },
  async readFile(fullPath: string): Promise<string> {
    const result = await Filesystem.readFile({
      path: fullPath,
      directory: VAULT_DIR,
      encoding: Encoding.UTF8,
    });
    return result.data as string;
  },
};

const mobileSearchIndex = new MobileSearchIndex(capacitorSearchFs);

async function searchVault(args: Record<string, unknown>): Promise<SearchMatch[]> {
  const vault = args.vault as string;
  const query = args.query as string;
  if (!query) return [];
  const cs = (args.caseSensitive as boolean) ?? false;
  const max = (args.maxResults as number) ?? 500;
  let re: RegExp | undefined;
  if (args.regex) {
    try { re = new RegExp(query, cs ? "" : "i"); }
    catch (err) { throw new Error(`Invalid regular expression: ${err instanceof Error ? err.message : String(err)}`); }
  }
  return mobileSearchIndex.search(vault, query, cs, max, re);
}

async function scanVaultTags(args: Record<string, unknown>): Promise<[string, string[], number][]> {
  const vaultRoot = args.path as string;
  const results: [string, string[], number][] = [];

  async function walk(dir: string, depth: number) {
    if (depth > MAX_DEPTH) return;
    try {
      const dirResult = await Filesystem.readdir({ path: dir, directory: VAULT_DIR });
      for (const file of dirResult.files) {
        const fullPath = joinPath(dir, file.name);
        if (file.type === "directory") {
          if (shouldSkipDir(file.name)) continue;
          await walk(fullPath, depth + 1);
        } else if (extname(file.name).toLowerCase() === ".md" && !file.name.startsWith(".")) {
          try {
            const fileResult = await Filesystem.readFile({
              path: fullPath,
              directory: VAULT_DIR,
              encoding: Encoding.UTF8,
            });
            const content = fileResult.data as string;
            const tags = extractTags(content);
            const wc = countWords(content);
            const relative = relativePath(vaultRoot, fullPath);
            if (tags.length > 0 || wc > 0) {
              results.push([relative, tags, wc]);
            }
          } catch { /* skip unreadable */ }
        }
      }
    } catch { /* skip */ }
  }

  await walk(vaultRoot, 0);
  return results;
}

/** Create a new vault folder (relative to external storage) with a welcome note. */
async function createVault(args: Record<string, unknown>): Promise<string> {
  const name = ((args.name as string) || "").trim();
  if (!name || name === "." || name === ".." || /[\\/:*?"<>|]/.test(name)) throw new Error("Invalid vault name");
  const target = joinPath((args.parent as string) || "", name);
  try {
    const existing = await Filesystem.readdir({ path: target, directory: VAULT_DIR });
    if (existing.files.some((f) => !f.name.startsWith("."))) throw new Error(`"${name}" already exists and is not empty`);
  } catch (err) {
    if (err instanceof Error && err.message.includes("not empty")) throw err;
    await Filesystem.mkdir({ path: target, directory: VAULT_DIR, recursive: true });
  }
  await Filesystem.writeFile({
    path: joinPath(target, "Welcome.md"),
    data: `# Welcome to ${name}\n\nThis is your new Grimoire vault. Every note is a plain Markdown file in this folder.\n`,
    directory: VAULT_DIR,
    encoding: Encoding.UTF8,
    recursive: true,
  });
  return target;
}

/** Desktop parity for scan_vault_meta (vault-wide panels, P1-1). Whole files. */
async function scanVaultMeta(args: Record<string, unknown>): Promise<[string, NoteMeta][]> {
  const vaultRoot = args.vault as string;
  const results: [string, NoteMeta][] = [];

  async function walk(dir: string, depth: number) {
    if (depth > MAX_DEPTH) return;
    try {
      const dirResult = await Filesystem.readdir({ path: dir, directory: VAULT_DIR });
      for (const file of dirResult.files) {
        const fullPath = joinPath(dir, file.name);
        if (file.type === "directory") {
          if (shouldSkipDir(file.name)) continue;
          await walk(fullPath, depth + 1);
        } else if (extname(file.name).toLowerCase() === ".md" && !file.name.startsWith(".")) {
          try {
            const r = await Filesystem.readFile({ path: fullPath, directory: VAULT_DIR, encoding: Encoding.UTF8 });
            results.push([relativePath(vaultRoot, fullPath), extractNoteMeta(r.data as string)]);
          } catch { /* skip unreadable */ }
        }
      }
    } catch { /* skip */ }
  }

  await walk(vaultRoot, 0);
  return results;
}

/** Desktop parity for find_link_candidates (rename link-updating, P0-4). */
async function findLinkCandidates(args: Record<string, unknown>): Promise<string[]> {
  const vaultRoot = args.vault as string;
  const needles = ((args.refs as string[]) || []).map((r) => "[[" + r.toLowerCase()).filter((n) => n.length > 2);
  if (needles.length === 0) return [];
  const out: string[] = [];

  async function walk(dir: string, depth: number) {
    if (depth > MAX_DEPTH) return;
    try {
      const dirResult = await Filesystem.readdir({ path: dir, directory: VAULT_DIR });
      for (const file of dirResult.files) {
        const fullPath = joinPath(dir, file.name);
        if (file.type === "directory") {
          if (shouldSkipDir(file.name)) continue;
          await walk(fullPath, depth + 1);
        } else if (extname(file.name).toLowerCase() === ".md") {
          try {
            const r = await Filesystem.readFile({ path: fullPath, directory: VAULT_DIR, encoding: Encoding.UTF8 });
            const content = (r.data as string).toLowerCase();
            if (needles.some((n) => content.includes(n))) out.push(relativePath(vaultRoot, fullPath));
          } catch { /* skip unreadable */ }
        }
      }
    } catch { /* skip */ }
  }

  await walk(vaultRoot, 0);
  return out;
}

// Walk every .md file in the vault, calling `visit` with its relative path and
// text until it returns false (result cap reached).
async function forEachMarkdown(
  vaultRoot: string,
  visit: (relative: string, content: string) => boolean,
): Promise<void> {
  let going = true;
  async function walk(dir: string, depth: number) {
    if (depth > MAX_DEPTH || !going) return;
    let files;
    try { files = (await Filesystem.readdir({ path: dir, directory: VAULT_DIR })).files; } catch { return; }
    for (const file of files) {
      if (!going) return;
      const fullPath = joinPath(dir, file.name);
      if (file.type === "directory") {
        if (shouldSkipDir(file.name)) continue;
        await walk(fullPath, depth + 1);
      } else if (extname(file.name).toLowerCase() === ".md") {
        let content: string;
        try {
          content = (await Filesystem.readFile({ path: fullPath, directory: VAULT_DIR, encoding: Encoding.UTF8 })).data as string;
        } catch { continue; }
        going = visit(relativePath(vaultRoot, fullPath), content);
      }
    }
  }
  await walk(vaultRoot, 0);
}

// Same contract as the Electron handlers (shared matchers in lib/linkScan).
async function findBacklinks(args: Record<string, unknown>): Promise<LinkHit[]> {
  const title = ((args.title as string) || "").trim();
  if (!title) return [];
  const exclude = args.excludePath as string | undefined;
  const max = (args.maxResults as number) ?? 1000;
  const out: LinkHit[] = [];
  await forEachMarkdown(args.vault as string, (rel, content) => {
    if (rel === exclude) return true;
    const idx = findBacklinkIndex(content, title, exclude);
    if (idx !== -1) out.push({ path: rel, snippet: snippetAround(content, idx, 40) });
    return out.length < max;
  });
  return out;
}

async function findUnlinkedMentions(args: Record<string, unknown>): Promise<LinkHit[]> {
  const title = ((args.title as string) || "").trim();
  if (title.length < 3) return [];
  const exclude = args.excludePath as string | undefined;
  const max = (args.maxResults as number) ?? 200;
  const out: LinkHit[] = [];
  await forEachMarkdown(args.vault as string, (rel, content) => {
    if (rel === exclude) return true;
    const idx = findUnlinkedMentionIndex(content, title);
    if (idx !== -1) out.push({ path: rel, snippet: snippetAround(content, idx, title.length) });
    return out.length < max;
  });
  return out;
}

// Vault-relative file as base64 (used by audio transcription). Android has no
// general file picker here, so only files inside the vault are readable.
async function readBinaryFile(args: Record<string, unknown>): Promise<{ base64: string; name: string }> {
  const p = args.path as string;
  if (!p || p.startsWith("/") || /^[a-z]+:/i.test(p)) {
    throw new Error("On Android only files inside the vault can be read");
  }
  validatePath(p);
  const r = await Filesystem.readFile({ path: joinPath(args.vault as string, p), directory: VAULT_DIR });
  // Without an encoding Capacitor returns base64 on native (a Blob on web).
  const data = r.data;
  const base64 = typeof data === "string" ? data : await blobToBase64(data);
  return { base64, name: basename(p) };
}

async function blobToBase64(b: Blob): Promise<string> {
  const buf = new Uint8Array(await b.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function readFileMetadata(args: Record<string, unknown>): Promise<VaultEntry> {
  const vault = args.vault as string;
  const filePath = args.path as string;
  validatePath(filePath);
  const fullPath = joinPath(vault, filePath);
  const fileResult = await Filesystem.readFile({
    path: fullPath,
    directory: VAULT_DIR,
    encoding: Encoding.UTF8,
  });
  const content = fileResult.data as string;
  const stat = await Filesystem.stat({ path: fullPath, directory: VAULT_DIR });
  return {
    path: filePath,
    name: basename(filePath),
    content: "",
    modified: stat.mtime ? new Date(stat.mtime).getTime() : Date.now(),
    size: stat.size ?? 0,
    tags: extractTags(content),
    word_count: countWords(content),
  };
}

async function listPlugins(args: Record<string, unknown>): Promise<string[]> {
  const vault = args.vault as string;
  try {
    const result = await Filesystem.readdir({
      path: joinPath(vault, ".grimoire/plugins"),
      directory: VAULT_DIR,
    });
    return result.files
      .filter((f) => f.name.endsWith(".js"))
      .map((f) => f.name)
      .sort();
  } catch { return []; }
}

async function listSnippets(args: Record<string, unknown>): Promise<{ name: string; css: string }[]> {
  const vault = args.vault as string;
  try {
    const result = await Filesystem.readdir({
      path: joinPath(vault, ".grimoire/snippets"),
      directory: VAULT_DIR,
    });
    const snippets: { name: string; css: string }[] = [];
    for (const f of result.files.filter((f) => f.name.endsWith(".css")).sort((a, b) => a.name.localeCompare(b.name))) {
      const fileResult = await Filesystem.readFile({
        path: joinPath(vault, ".grimoire/snippets", f.name),
        directory: VAULT_DIR,
        encoding: Encoding.UTF8,
      });
      snippets.push({ name: f.name, css: fileResult.data as string });
    }
    return snippets;
  } catch { return []; }
}

async function writeAbsoluteFile(args: Record<string, unknown>): Promise<void> {
  const filePath = args.path as string;
  const content = args.content as string;
  if (!filePath || hasParentSegment(filePath) || filePath.startsWith("/")) {
    throw new Error("Invalid file path");
  }
  await Filesystem.writeFile({
    path: filePath,
    data: content,
    directory: VAULT_DIR,
    encoding: Encoding.UTF8,
    recursive: true,
  });
}

async function copyFileToVault(args: Record<string, unknown>): Promise<string> {
  const src = args.src as string;
  const vault = args.vault as string;
  const destRelative = args.destRelative as string;
  validatePath(vault);
  validatePath(src);
  validatePath(destRelative);

  // Check if destination exists, add suffix if needed
  let finalRelative = destRelative;
  let exists = true;
  try {
    await Filesystem.stat({ path: joinPath(vault, finalRelative), directory: VAULT_DIR });
  } catch { exists = false; }

  if (exists) {
    const ext = extname(destRelative);
    const stem = basename(destRelative).slice(0, -ext.length || undefined);
    const dir = dirname(destRelative);
    let n = 1;
    while (exists) {
      finalRelative = joinPath(dir, `${stem}-${n}${ext}`);
      try {
        await Filesystem.stat({ path: joinPath(vault, finalRelative), directory: VAULT_DIR });
        n++;
      } catch { exists = false; }
    }
  }

  await Filesystem.copy({
    from: src,
    to: joinPath(vault, finalRelative),
    directory: VAULT_DIR,
    toDirectory: VAULT_DIR,
  });
  return finalRelative;
}

async function writeBinaryToVault(args: Record<string, unknown>): Promise<string> {
  const vault = args.vault as string;
  const dest_relative = ((args.destRelative ?? args.dest_relative) as string);
  const base64_data = ((args.base64Data ?? args.base64_data) as string);
  validatePath(vault);
  validatePath(dest_relative);

  let finalRelative = dest_relative;
  let exists = true;
  try {
    await Filesystem.stat({ path: joinPath(vault, finalRelative), directory: VAULT_DIR });
  } catch { exists = false; }

  if (exists) {
    const ext = extname(dest_relative);
    const stem = basename(dest_relative).slice(0, -ext.length || undefined);
    const dir = dirname(dest_relative);
    let n = 1;
    while (exists) {
      finalRelative = joinPath(dir, `${stem}-${n}${ext}`);
      try {
        await Filesystem.stat({ path: joinPath(vault, finalRelative), directory: VAULT_DIR });
        n++;
      } catch { exists = false; }
    }
  }

  await Filesystem.writeFile({
    path: joinPath(vault, finalRelative),
    data: base64_data,
    directory: VAULT_DIR,
    recursive: true,
  });
  return finalRelative;
}

async function exportPdf(args: Record<string, unknown>): Promise<string> {
  const htmlContent = args.htmlContent as string;
  const vault = (args.vault as string) ?? "";
  if (vault) validatePath(vault);
  try {
    const fileName = `exports/grimoire-export-${Date.now()}.html`;
    const path = vault ? joinPath(vault, fileName) : fileName;
    await Filesystem.writeFile({
      path,
      data: htmlContent,
      directory: VAULT_DIR,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    const uri = await Filesystem.getUri({ path, directory: VAULT_DIR });
    await Share.share({
      title: "Grimoire Export",
      url: uri.uri,
      dialogTitle: "Export Note (share or print to PDF)",
    });
    return path;
  } catch (err) {
    console.warn("CapacitorBridge: file export failed, sharing as text:", err);
    await Share.share({ title: "Grimoire Export", text: htmlContent, dialogTitle: "Export Note" });
    return "shared";
  }
}

async function exportMarkdown(args: Record<string, unknown>): Promise<void> {
  const content = args.content as string;
  const rawName = (args.filename as string) || `grimoire-export-${Date.now()}.md`;
  const safeName = basename(rawName).replace(/[^A-Za-z0-9._ -]/g, "_") || `grimoire-export-${Date.now()}.md`;
  try {
    const path = `exports/${safeName}`;
    await Filesystem.writeFile({ path, data: content, directory: VAULT_DIR, encoding: Encoding.UTF8, recursive: true });
    const uri = await Filesystem.getUri({ path, directory: VAULT_DIR });
    await Share.share({ url: uri.uri, dialogTitle: "Export Markdown" });
  } catch {
    await Share.share({ title: safeName, text: content, dialogTitle: "Export Note" });
  }
}

// ─── CapacitorBridge class ──────────────────────────────────────────────────

const VAULT_MUTATING_CMDS = new Set([
  "write_file", "create_file_exclusive", "delete_file", "rename_file", "move_file", "create_folder",
  "rename_folder", "delete_folder", "copy_folder", "copy_file_to_vault", "write_binary_to_vault",
  "cloud:fs-write", "cloud:fs-trash",
]);

export class CapacitorBridge implements IBridge {
  readonly platform = "capacitor" as const;
  readonly isMobile = true;

  private _watchInterval: ReturnType<typeof setInterval> | null = null;
  private _fileHashes = new Map<string, number>(); // path → mtime for change detection

  async invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    const a = args ?? {};
    // Any change to the vault's files makes the cached search file list stale;
    // without this, new or renamed notes were unsearchable for 5 minutes (P1-2).
    if (VAULT_MUTATING_CMDS.has(cmd)) mobileSearchIndex.invalidate();
    switch (cmd) {
      // ── Vault operations ──
      case "list_vault_files": return listVaultFiles(a) as T;
      case "read_file": return readFile(a) as T;
      case "write_file": return writeFile(a) as T;
      case "create_file_exclusive": return createFileExclusive(a) as T;
      case "delete_file": return deleteFile(a) as T;
      case "rename_file": return renameFile(a) as T;
      case "move_file": return renameFile(a) as T;
      case "create_folder": return createFolder(a) as T;
      case "rename_folder": return renameFolder(a) as T;
      case "delete_folder": return deleteFolder(a) as T;
      case "list_vault_folders": return listVaultFolders(a) as T;
      case "search_vault": return searchVault(a) as T;
      case "scan_vault_tags": return scanVaultTags(a) as T;
      case "find_link_candidates": return findLinkCandidates(a) as T;
      case "find_backlinks": return findBacklinks(a) as T;
      case "copy_folder": return copyFolder(a) as T;
      case "find_unlinked_mentions": return findUnlinkedMentions(a) as T;
      case "read_binary_file": return readBinaryFile(a) as T;
      case "scan_vault_meta": return scanVaultMeta(a) as T;
      case "read_file_metadata": return readFileMetadata(a) as T;
      case "list_plugins": return listPlugins(a) as T;
      case "list_snippets": return listSnippets(a) as T;
      case "write_absolute_file": return writeAbsoluteFile(a) as T;
      case "copy_file_to_vault": return copyFileToVault(a) as T;
      case "write_binary_to_vault": return writeBinaryToVault(a) as T;
      case "export_pdf": return exportPdf(a) as T;
      case "export_markdown": return exportMarkdown(a) as T;

      // ── Per-vault lock ──
      // The lock exists on desktop to stop the SAME vault auto-saving from two
      // Electron windows at once. Android is single-instance — there is no second
      // window — so the lock always succeeds and release is a no-op. Returning the
      // desktop-shaped { ok: true } keeps App.tsx's load path identical across
      // platforms (without this the default case returns undefined, which App.tsx
      // reads as "already open elsewhere" and backs out of loading the vault).
      case "vault:acquire-lock": return { ok: true } as T;
      case "vault:release-lock": return undefined as T;
      // Desktop-only backstop control; Android has no force-close timer.
      case "window:cancel-close": return undefined as T;
      case "vault:create": return createVault(a) as T;

      // ── Cloud sync (Google Drive / OneDrive) ──
      case "cloud:fs-list":
      case "cloud:fs-stat":
      case "cloud:fs-read":
      case "cloud:fs-write":
      case "cloud:fs-trash":
      case "cloud:http":
      case "icloud:info":
      case "icloud:download": {
        const { mobileCloudCommand } = await import("./mobileCloud");
        return (await mobileCloudCommand(cmd, a)) as T;
      }

      // ── On-device Git (isomorphic-git over @capacitor/filesystem, lazy-loaded) ──
      case "git_status":
      case "git_init":
      case "git_log":
      case "git_diff":
      case "git_commit":
      case "git_stage":
      case "git_unstage":
      case "git_add_to_gitignore":
      case "git_file_log":
      case "git_show_file":
      case "git_commit_file_diff": {
        const { handleMobileGit } = await import("./mobileGit");
        return handleMobileGit(cmd, a) as T;
      }

      // ── AI: real on-device embedding index (LAN Ollama via fetch) ──
      case "index_vault": return indexVault(a) as T;
      case "index_note": return indexVault(a) as T;
      case "get_index_stats": return getIndexStats(a) as T;
      case "semantic_search": return semanticSearch(a) as T;
      case "hybrid_rag_search": return hybridRagSearch(a) as T;

      // ── System ──
      case "show_in_explorer": return undefined as T;
      case "open_in_default_app": {
        const target = (a.path as string) ?? "";
        if (target) {
          // A missing file rejects, as on desktop, so callers can say so.
          // Share also rejects when the user closes its sheet: not a failure.
          await Filesystem.stat({ path: target, directory: VAULT_DIR });
          const uri = await Filesystem.getUri({ path: target, directory: VAULT_DIR });
          try {
            await Share.share({ url: uri.uri, dialogTitle: "Open with…" });
          } catch (err) {
            console.warn("CapacitorBridge: open_in_default_app failed:", err);
          }
        }
        return undefined as T;
      }
      case "watcher:start": return undefined as T;
      case "watcher:stop": {
        if (this._watchInterval) {
          clearInterval(this._watchInterval);
          this._watchInterval = null;
        }
        return undefined as T;
      }

      default:
        console.warn(`CapacitorBridge: unhandled IPC command "${cmd}"`);
        return undefined as T;
    }
  }

  async open(opts: DialogOpenOpts): Promise<string | string[] | null> {
    if (opts.directory) {
      // On mobile, return the default vault directory. Users can change
      // this in settings later.
      try {
        await Filesystem.mkdir({
          path: DEFAULT_VAULT_DIR,
          directory: VAULT_DIR,
          recursive: true,
        });
      } catch { /* already exists */ }

      // Return the path RELATIVE to VAULT_DIR — every other bridge
      // op resolves vault paths as joinPath(vault, …) + directory External,
      // so returning the absolute URI here double-prefixed every file op
      // and the vault silently failed to load.
      return DEFAULT_VAULT_DIR;
    }
    // File picker not available in base Capacitor — return null
    return null;
  }

  async save(_opts?: DialogSaveOpts): Promise<string | null> {
    // On mobile, use Share instead of save dialog
    return null;
  }

  async watchDir(
    path: string,
    callback: () => void,
    _opts?: WatchOpts,
  ): Promise<() => void> {
    // Poll for changes every 5 seconds (no native file watcher on mobile)
    // This will be replaced by Grip WebSocket in Phase 5
    const pollInterval = 5000;

    const populateHashes = async () => {
      try {
        const entries = await listVaultFiles({ path, detectAllExtensions: false });
        const hashes = new Map<string, number>();
        for (const entry of entries) hashes.set(entry.path, entry.modified);
        this._fileHashes = hashes;
      } catch { /* vault might not be ready yet */ }
    };

    let checking = false;
    const checkChanges = async () => {
      if (checking) return;
      checking = true;
      try {
        const entries = await listVaultFiles({ path, detectAllExtensions: false });
        let changed = false;
        const newHashes = new Map<string, number>();

        for (const entry of entries) {
          newHashes.set(entry.path, entry.modified);
          const oldMtime = this._fileHashes.get(entry.path);
          if (oldMtime === undefined || oldMtime !== entry.modified) {
            changed = true;
          }
        }

        // Check for deletions
        for (const key of this._fileHashes.keys()) {
          if (!newHashes.has(key)) changed = true;
        }

        this._fileHashes = newHashes;
        if (changed) { mobileSearchIndex.invalidate(); callback(); }
      } catch { /* vault might not be ready yet */ } finally {
        checking = false;
      }
    };

    // Populate hashes first without triggering callback, then start polling
    await populateHashes();

    // Clear any pre-existing watcher before starting a new one
    if (this._watchInterval) {
      clearInterval(this._watchInterval);
      this._watchInterval = null;
    }
    this._watchInterval = setInterval(checkChanges, pollInterval);

    return () => {
      if (this._watchInterval) {
        clearInterval(this._watchInterval);
        this._watchInterval = null;
      }
    };
  }

  getCurrentWindow(): BridgeWindow {
    return {
      minimize: () => { /* not supported on mobile */ },
      toggleMaximize: () => { /* not supported on mobile */ },
      close: () => { /* not supported on mobile */ },
      destroy: () => Promise.resolve(),
      onCloseRequested: (
        handler: (event: { preventDefault: () => void }) => void | Promise<void>,
      ) => {
        // Map Android back button to close handler
        const listener = App.addListener("backButton", () => {
          let prevented = false;
          const event = { preventDefault: () => { prevented = true; } };
          const result = handler(event);
          if (result instanceof Promise) {
            result.then(() => {
              if (!prevented) App.exitApp();
            }).catch(() => {
              App.exitApp();
            });
          } else {
            if (!prevented) App.exitApp();
          }
        });
        return Promise.resolve(() => { listener.then(l => l.remove()); });
      },
    };
  }

  convertFileSrc(filePath: string): string {
    return Capacitor.convertFileSrc(filePath);
  }

  listen<T = unknown>(
    _event: string,
    _handler: (e: { payload: T }) => void,
  ): Promise<() => void> {
    // Events will be wired up via Grip WebSocket in Phase 5
    return Promise.resolve(() => { /* no events on mobile — wired via Grip WebSocket in Phase 5 */ });
  }

  async openNoteWindow(_opts: { url: string; title: string }): Promise<void> {
    // Multi-window not supported on mobile — no-op
  }
}
