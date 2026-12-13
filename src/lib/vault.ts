import { invoke } from "@/lib/bridge";
import type { Note } from "@/store";
import { updateWikilinks } from "./wikilinkUpdater";

interface SnippetEntry {
  name: string;
  css: string;
}

export interface VaultEntry {
  path: string;
  name: string;
  content: string;
  modified: number;
  size: number;
  tags: string[];
  word_count: number;
  is_dir?: boolean;
}

export async function loadVault(vaultPath: string, detectAllExtensions?: boolean, showHiddenFolders?: boolean, showHiddenFiles?: boolean): Promise<{ notes: Note[]; folders: string[] }> {
  const entries: VaultEntry[] = await invoke("list_vault_files", {
    path: vaultPath,
    detectAllExtensions: detectAllExtensions ?? false,
    showHiddenFolders: showHiddenFolders ?? false,
    showHiddenFiles: showHiddenFiles ?? false,
  });
  const notes = entries.filter((e) => !e.is_dir).map((e) => entryToNote(e));
  const folders = entries.filter((e) => e.is_dir).map((e) => e.path);
  return { notes, folders };
}

export async function readNote(vaultPath: string, relativePath: string): Promise<string> {
  return invoke<string>("read_file", { vault: vaultPath, path: relativePath });
}

export async function writeNote(vaultPath: string, relativePath: string, content: string): Promise<void> {
  return invoke("write_file", { vault: vaultPath, path: relativePath, content });
}

export async function deleteNoteFile(vaultPath: string, relativePath: string): Promise<void> {
  const { getBridge } = await import("@/lib/bridge");
  if (!getBridge().isMobile) {
    await invoke("trash:move", { vault: vaultPath, path: relativePath });
    return;
  }
  return invoke("delete_file", { vault: vaultPath, path: relativePath });
}

export async function renameNoteFile(
  vaultPath: string,
  oldPath: string,
  newPath: string
): Promise<void> {
  return invoke("rename_file", { vault: vaultPath, oldPath, newPath });
}

/**
 * Rename a note file and update all wikilinks referencing it in other notes.
 * Reads autoUpdateLinks from the store to decide whether to propagate.
 *
 * Candidates come from an uncapped backend scan (find_link_candidates) — the
 * old search_vault lookup read only 200 files, leaving broken links (P0-4).
 * `readLive` lets callers supply a note's current in-memory text (unsaved
 * edits); without it the file on disk is used. Returns the paths that could
 * NOT be updated so callers can tell the user.
 */
export async function renameNoteWithLinkUpdate(
  vaultPath: string,
  oldPath: string,
  newPath: string,
  oldTitle: string,
  newTitle: string,
  notes: Note[],
  autoUpdateLinks: boolean,
  updateNoteContent: (noteId: string, content: string) => void,
  readLive?: (note: Note) => Promise<string>,
  onRenamed?: () => void,
): Promise<{ failed: string[]; linkScanError?: string }> {
  await renameNoteFile(vaultPath, oldPath, newPath);
  // The file has moved: let the caller record that BEFORE link repair, so a
  // failure below can't leave the app pointing at the old path.
  onRenamed?.();

  if (!autoUpdateLinks) return { failed: [] };

  const oldPathNoExt = oldPath.replace(/\.md$/, "");
  const refs = [...new Set([oldTitle, oldPathNoExt, oldPathNoExt.split("/").pop() ?? oldTitle])];
  let candidatePaths: Set<string>;
  try {
    candidatePaths = new Set(await invoke<string[]>("find_link_candidates", { vault: vaultPath, refs }));
  } catch (err) {
    console.error("renameNoteWithLinkUpdate: link scan failed", err);
    return { failed: [], linkScanError: err instanceof Error ? err.message : String(err) };
  }

  const failed: string[] = [];
  const hydrated: Note[] = [];
  const toProcess = notes.filter((n) => candidatePaths.has(n.path) && n.path !== oldPath);

  const CHUNK_SIZE = 50;
  for (let i = 0; i < toProcess.length; i += CHUNK_SIZE) {
    const chunk = toProcess.slice(i, i + CHUNK_SIZE);
    const results = await Promise.all(
      chunk.map(async (n) => {
        try {
          const content = readLive ? await readLive(n) : await readNote(vaultPath, n.path);
          return { ...n, content };
        } catch {
          failed.push(n.path);
          return null;
        }
      })
    );
    for (const r of results) if (r) hydrated.push(r);
  }

  const updates = updateWikilinks(hydrated, oldTitle, oldPath, newTitle, newPath);
  for (const { noteId, newContent } of updates) {
    const note = hydrated.find((n) => n.id === noteId);
    if (!note) continue;
    try {
      await writeNote(vaultPath, note.path, newContent);
      updateNoteContent(noteId, newContent);
    } catch (err) {
      console.error(`Failed to write ${note.path}:`, err);
      failed.push(note.path);
    }
  }
  if (failed.length > 0) {
    console.warn(`renameNoteWithLinkUpdate: ${failed.length} file(s) not updated`, failed);
  }
  return { failed };
}

export function titleToFilename(title: string): string {
  return (
    title
      .trim()
      .replace(/[/\\:*?"<>|]/g, "")
      .replace(/\s+/g, "-")
      .slice(0, 100) || "untitled"
  ) + ".md";
}

export async function createFolder(vaultPath: string, folderPath: string): Promise<void> {
  return invoke("create_folder", { vault: vaultPath, path: folderPath });
}

/**
 * Load CSS snippets from <vault>/.grimoire/snippets/*.css and inject them
 * into a single <style id="grimoire-snippets"> element in the document head.
 * Safe to call multiple times — replaces the previous injection on each call.
 */
export async function loadSnippets(vaultPath: string): Promise<void> {
  let snippets: SnippetEntry[];
  try {
    snippets = await invoke<SnippetEntry[]>("list_snippets", { vault: vaultPath });
  } catch (err) {
    console.warn("No snippets dir or command unavailable:", err);
    return;
  }

  const combined = snippets.map((s) => `/* ${s.name} */\n${s.css}`).join("\n\n");

  let el = document.getElementById("grimoire-snippets") as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = "grimoire-snippets";
    document.head.appendChild(el);
  }
  el.textContent = combined;
}

function entryToNote(e: VaultEntry): Note {
  const title = titleFromPath(e.name);
  return {
    id: e.path,
    title,
    content: e.content,
    path: e.path,
    tags: e.tags ?? extractTags(e.content),
    createdAt: e.modified,
    updatedAt: e.modified,
    wordCount: e.word_count ?? countWords(e.content),
    size: e.size ?? 0,
  };
}

function titleFromPath(filename: string): string {
  if (/\.md$/i.test(filename)) {
    return filename.replace(/\.md$/i, "");
  }
  if (/\.excalidraw$/i.test(filename)) {
    return filename.replace(/\.excalidraw$/i, "");
  }
  return filename;
}

function extractTags(content: string): string[] {
  const frontmatter = content.match(/^---\n([\s\S]*?)\n---/);
  if (frontmatter) {
    const tagsLine = frontmatter[1].match(/^tags:\s*\[([^\]]*)\]/m);
    if (tagsLine) {
      return tagsLine[1].split(",").map((t) => t.trim().replace(/['"]/g, "")).filter(Boolean);
    }
    const tagsList = frontmatter[1].match(/^tags:\n((?:\s*-\s*.+\n?)+)/m);
    if (tagsList) {
      return tagsList[1]
        .split("\n")
        .map((l) => l.replace(/^\s*-\s*/, "").trim())
        .filter(Boolean);
    }
  }
  // Inline #tags — require whitespace or start-of-line before #, exclude code fences and URLs
  const stripped = content
    .replace(/^```[\s\S]*?^```/gm, "")  // remove fenced code blocks
    .replace(/`[^`]+`/g, "")             // remove inline code
    .replace(/https?:\/\/[^\s)]+/g, ""); // remove URLs with anchors
  return [...new Set((stripped.match(/(?:^|[\s])#([a-zA-Z0-9_/-]+)/gm) || []).map((t) => t.trim().slice(1)))];
}

function countWords(content: string): number {
  return content
    .replace(/```[\s\S]*?```/g, "")
    .replace(/[#*_`[\]()]/g, "")
    .split(/\s+/)
    .filter(Boolean).length;
}
