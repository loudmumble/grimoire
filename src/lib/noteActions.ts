/**
 * One implementation of every note/file action that a context menu can run.
 *
 * Before this module each menu (file explorer, tab bar, the note's "more
 * options" menu, editor and reading view) carried its own copy of rename,
 * move, delete, copy-path and so on. The copies drifted: one moved files
 * without updating links, one called delete "permanent" while it went to the
 * trash, and items fixed in one menu stayed broken in the others. Every menu
 * now calls these functions, so a fix lands everywhere at once.
 */
import { useStore, type Note } from "@/store";
import { getBridge, invoke, WebviewWindow } from "@/lib/bridge";
import { deleteNoteFile, writeNote } from "@/lib/vault";
import { renameNoteAndLinks, getLiveNoteContent, applyNoteContentChange } from "@/lib/liveContent";
import { appPrompt, appConfirm, appAlert } from "@/components/ui/AppDialog";
import { openFolderPicker } from "@/components/ui/FolderPicker";
import { buildRenamedPath } from "@/lib/fileTypes";
import { openVersionHistory } from "@/components/ui/VersionHistory";

// ─── Platform ────────────────────────────────────────────────────────────────

/** True on Android/iOS (Capacitor). Desktop-only items are hidden there. */
export function isMobilePlatform(): boolean {
  try {
    return getBridge().isMobile;
  } catch {
    return false;
  }
}

// ─── Pure helpers (unit-tested) ─────────────────────────────────────────────

export function grimoireUrl(vaultName: string | null | undefined, notePath: string): string {
  const vault = encodeURIComponent(vaultName || "Grimoire");
  const file = encodeURIComponent(notePath.replace(/\.md$/i, ""));
  return `grimoire://open?vault=${vault}&file=${file}`;
}

export function absoluteNotePath(vaultPath: string | null | undefined, notePath: string): string {
  if (!vaultPath) return notePath;
  return `${vaultPath.replace(/[\\/]+$/, "")}/${notePath}`;
}

/** Find the note a wikilink target points at (title, path, or path + .md). */
export function resolveLinkTarget(notes: Note[], target: string): Note | undefined {
  const lower = target.trim().toLowerCase();
  if (!lower) return undefined;
  const withMd = lower.endsWith(".md") ? lower : `${lower}.md`;
  return notes.find(
    (n) => n.title.toLowerCase() === lower || n.path.toLowerCase() === lower || n.path.toLowerCase() === withMd,
  );
}

/** Tabs that "Close others" would close: everything except the note and pinned tabs. */
export function tabsToCloseForOthers(openTabs: string[], pinned: string[], keepId: string): string[] {
  return openTabs.filter((id) => id !== keepId && !pinned.includes(id));
}

/** Tabs that "Close tabs to the right" would close (pinned tabs are kept). */
export function tabsToCloseToRight(openTabs: string[], pinned: string[], fromId: string): string[] {
  const idx = openTabs.indexOf(fromId);
  if (idx < 0) return [];
  return openTabs.slice(idx + 1).filter((id) => !pinned.includes(id));
}

/** Tabs that "Close all" would close (pinned tabs are kept, as in Obsidian). */
export function tabsToCloseAll(openTabs: string[], pinned: string[]): string[] {
  return openTabs.filter((id) => !pinned.includes(id));
}

/** First free "Untitled.<ext>", "Untitled-2.<ext>", ... in a folder. */
export function nextUntitledPath(existingPaths: Iterable<string>, folder: string, ext: string): string {
  const taken = new Set([...existingPaths].map((p) => p.toLowerCase()));
  const prefix = folder ? `${folder}/` : "";
  let name = `Untitled.${ext}`;
  for (let n = 2; taken.has(`${prefix}${name}`.toLowerCase()); n++) name = `Untitled-${n}.${ext}`;
  return `${prefix}${name}`;
}

// ─── Clipboard ──────────────────────────────────────────────────────────────

export function copyText(text: string): void {
  void navigator.clipboard?.writeText(text).catch((err) => console.warn("Clipboard write failed:", err));
}

export function copyVaultPath(note: Note): void {
  copyText(note.path);
}

export function copyAbsolutePath(note: Note): void {
  copyText(absoluteNotePath(useStore.getState().vaultPath, note.path));
}

export function copyGrimoireUrl(note: Note): void {
  copyText(grimoireUrl(useStore.getState().vaultName, note.path));
}

// ─── Opening ────────────────────────────────────────────────────────────────

/**
 * "Open in new tab" always opens a tab, whatever the openNotesInNewTab
 * setting says (that setting only governs plain clicks).
 */
export function openInNewTab(noteId: string): void {
  useStore.getState().openTab(noteId);
}

export function openToTheRight(noteId: string): void {
  useStore.getState().setSplitNoteId(noteId);
}

export function openNoteInNewWindow(noteId: string): void {
  const st = useStore.getState();
  const note = st.notes.find((n) => n.id === noteId);
  const label = `note-${noteId.replace(/[^a-zA-Z0-9]/g, "-")}`;
  new WebviewWindow(label, {
    title: `${note?.title || "Untitled"} — Grimoire`,
    width: 800,
    height: 600,
    minWidth: 400,
    minHeight: 300,
    decorations: false,
    // The new window must open the SAME vault, or it lands on Welcome.
    url: `index.html?${new URLSearchParams({
      vault: st.vaultPath ?? "",
      name: st.vaultName ?? "",
      noteId,
      window: "secondary",
    }).toString()}`,
  });
}

/** Make `noteId` the active tab (opening it if needed), then run `fn` next frame. */
function withNoteActive(noteId: string, fn: () => void): void {
  const st = useStore.getState();
  if ((st.activeTabId ?? st.activeNoteId) === noteId) {
    fn();
    return;
  }
  if (st.openTabs.includes(noteId)) st.setActiveTab(noteId);
  else st.openTab(noteId);
  requestAnimationFrame(() => fn());
}

/** Ask the app to open the PDF export dialog for this note. */
export function exportNoteToPdf(noteId: string): void {
  window.dispatchEvent(new CustomEvent("grimoire:export-pdf", { detail: { noteId } }));
}

export function openFindBar(noteId: string, replace: boolean): void {
  withNoteActive(noteId, () => {
    window.dispatchEvent(new CustomEvent("grimoire:open-findbar", { detail: { replace } }));
  });
}

export function setNoteViewMode(noteId: string, mode: "edit" | "read" | "source"): void {
  withNoteActive(noteId, () => useStore.getState().setEditorMode(mode));
}

// ─── Tabs ───────────────────────────────────────────────────────────────────

export function closeTabForce(noteId: string): void {
  useStore.getState().closeTab(noteId, true);
}

export function togglePinTab(noteId: string): void {
  const st = useStore.getState();
  if (st.isPinned(noteId)) st.unpinTab(noteId);
  else st.pinTab(noteId);
}

export function toggleBookmark(noteId: string): void {
  useStore.getState().toggleStar(noteId);
}

export function closeTabs(ids: string[]): void {
  const st = useStore.getState();
  for (const id of ids) st.closeTab(id);
}

export function closeOtherTabs(noteId: string): void {
  const { openTabs, pinnedTabIds } = useStore.getState();
  closeTabs(tabsToCloseForOthers(openTabs, pinnedTabIds, noteId));
}

export function closeTabsToTheRight(noteId: string): void {
  const { openTabs, pinnedTabIds } = useStore.getState();
  closeTabs(tabsToCloseToRight(openTabs, pinnedTabIds, noteId));
}

export function closeAllTabs(): void {
  const { openTabs, pinnedTabIds } = useStore.getState();
  closeTabs(tabsToCloseAll(openTabs, pinnedTabIds));
}

// ─── File operations ───────────────────────────────────────────────────────

export async function renameNoteWithPrompt(note: Note): Promise<void> {
  const raw = await appPrompt("Rename note:", note.title);
  const newTitle = raw?.replace(/[/\\]/g, "-").trim() || null;
  if (!newTitle || newTitle === note.title) return;
  const st = useStore.getState();
  const newPath = buildRenamedPath(note.path, newTitle);
  if (newPath !== note.path && st.notes.some((n) => n.id !== note.id && n.path.toLowerCase() === newPath.toLowerCase())) {
    await appAlert(`A file named "${newPath}" already exists.`);
    return;
  }
  if (!st.vaultPath) {
    st.renameNote(note.id, newPath, newTitle, newPath);
    return;
  }
  try {
    const { failed } = await renameNoteAndLinks(st.vaultPath, note, newPath, newTitle);
    if (failed.length > 0) await appAlert(`Renamed, but links in ${failed.length} note(s) could not be updated:\n${failed.join("\n")}`);
  } catch (err) {
    await appAlert(`Couldn't rename "${note.title}": ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Move a note to a folder chosen in the picker, updating links to it. */
export async function moveNoteWithPicker(note: Note, knownFolders?: string[]): Promise<void> {
  const st = useStore.getState();
  const vaultPath = st.vaultPath;
  if (!vaultPath) return;
  try {
    const folders: string[] = knownFolders
      ?? await invoke("list_vault_folders", { path: vaultPath, showHiddenFolders: st.showHiddenFolders });
    const currentFolder = note.path.includes("/") ? note.path.substring(0, note.path.lastIndexOf("/")) : "";
    const target = await openFolderPicker({ title: `Move "${note.title}" to...`, folders, currentPath: currentFolder });
    if (target === null) return;
    const filename = note.path.split("/").pop() || note.path;
    const newPath = target ? `${target}/${filename}` : filename;
    if (newPath === note.path) return;
    if (useStore.getState().notes.some((n) => n.path.toLowerCase() === newPath.toLowerCase())) {
      await appAlert(`A file named "${newPath}" already exists.`);
      return;
    }
    const { failed } = await renameNoteAndLinks(vaultPath, note, newPath, note.title);
    if (failed.length > 0) {
      await appAlert(`Moved, but links in ${failed.length} note(s) could not be updated:\n${failed.join("\n")}`);
    }
  } catch (err) {
    console.error("Move file error:", err);
    await appAlert(`Couldn't move "${note.title}": ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The confirmation text for deleting a note on this platform. */
export function deleteConfirmMessage(note: Note, mobile: boolean): string {
  const name = note.title || "Untitled";
  // Desktop moves the file to the vault trash (restorable); mobile deletes it.
  return mobile
    ? `Delete "${name}"? This cannot be undone.`
    : `Move "${name}" to the trash?`;
}

/** Confirm, then delete (desktop: to trash). Returns true if deleted. */
export async function deleteNoteWithConfirm(note: Note): Promise<boolean> {
  if (!(await appConfirm(deleteConfirmMessage(note, isMobilePlatform())))) return false;
  const st = useStore.getState();
  if (st.vaultPath) {
    try {
      await deleteNoteFile(st.vaultPath, note.path);
    } catch (err) {
      await appAlert(`Couldn't delete "${note.title}": ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }
  useStore.getState().deleteNote(note.id);
  return true;
}

export async function mergeNoteWithPrompt(note: Note): Promise<void> {
  const st = useStore.getState();
  const vaultPath = st.vaultPath;
  const others = st.notes.filter((n) => n.id !== note.id);
  if (!vaultPath || others.length === 0) return;
  const list = others.map((n, i) => `${i + 1}. ${n.title}`).join("\n");
  const choice = await appPrompt(`Merge another file into "${note.title}".\n\nSelect by number:\n${list}`, "1");
  if (choice === null) return;
  const src = others[parseInt(choice, 10) - 1];
  if (!src) return;
  try {
    // Use the REAL texts (notes[].content is "" for notes loaded from disk).
    const [targetText, srcText] = await Promise.all([
      getLiveNoteContent(vaultPath, note),
      getLiveNoteContent(vaultPath, src),
    ]);
    const merged = `${targetText.trimEnd()}\n\n---\n\n# Merged from: ${src.title}\n\n${srcText}`;
    await writeNote(vaultPath, note.path, merged);
    applyNoteContentChange(note.id, merged);
    useStore.getState().markSaved(note.id);
  } catch (err) {
    await appAlert(`Couldn't merge: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Insert `key: value` into a note's frontmatter (creating it if needed). Pure. */
export function addFrontmatterProperty(content: string, key: string, value: string): string {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (m) return `---\n${m[1].trimEnd()}\n${key}: ${value}\n---\n${content.slice(m[0].length)}`;
  return `---\n${key}: ${value}\n---\n\n${content}`;
}

export async function addNotePropertyWithPrompt(note: Note): Promise<void> {
  const vaultPath = useStore.getState().vaultPath;
  if (!vaultPath) return;
  const key = (await appPrompt("Property name (e.g., 'author', 'status'):"))?.trim();
  if (!key) return;
  const value = await appPrompt(`Value for "${key}":`, "");
  if (value === null) return;
  let live: string;
  try {
    live = await getLiveNoteContent(vaultPath, note);
  } catch (err) {
    await appAlert(`Couldn't read "${note.title}": ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const next = addFrontmatterProperty(live, key, value);
  try {
    await writeNote(vaultPath, note.path, next);
    applyNoteContentChange(note.id, next);
    useStore.getState().markSaved(note.id);
  } catch (err) {
    await appAlert(`Couldn't save property: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function openNoteVersionHistory(note: Note): void {
  const vaultPath = useStore.getState().vaultPath;
  if (vaultPath) void openVersionHistory({ note, vaultPath });
}

export async function openInDefaultApp(note: Note): Promise<void> {
  const vaultPath = useStore.getState().vaultPath;
  if (!vaultPath) return;
  try {
    await invoke("open_in_default_app", { path: absoluteNotePath(vaultPath, note.path) });
  } catch (err) {
    console.error("Open in default app error:", err);
  }
}

export async function showInSystemExplorer(pathInVault: string): Promise<void> {
  const vaultPath = useStore.getState().vaultPath;
  if (!vaultPath) return;
  try {
    await invoke("show_in_explorer", { path: absoluteNotePath(vaultPath, pathInVault) });
  } catch (err) {
    console.error("Show in explorer error:", err);
  }
}

/** Show the note in the file explorer: open the sidebar, expand parents, flash it. */
export function revealInNavigation(note: Note): void {
  const st = useStore.getState();
  if (st.sidebarCollapsed) st.setSidebarCollapsed(false);
  st.setSidebarView("folders");
  const parts = note.path.split("/");
  const parents: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) parents.push(parts.slice(0, i + 1).join("/"));
  if (parents.length) st.ensureFoldersExpanded(parents);
  setTimeout(() => {
    const el = document.querySelector(`[data-note-id="${CSS.escape(note.id)}"]`) as HTMLElement | null;
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.style.outline = "2px solid var(--mauve)";
    setTimeout(() => { el.style.outline = ""; }, 1500);
  }, 100);
}

/** "Open linked view" panels from Obsidian's note menu. */
export function openLinkedView(noteId: string, view: "graph" | "backlinks" | "outgoing" | "outline" | "properties"): void {
  withNoteActive(noteId, () => {
    const st = useStore.getState();
    if (view === "graph") st.setGraphViewOpen(true);
    else if (view === "properties") st.setShowFrontmatter(true);
    else st.setRightSidebarTab(view);
  });
}

/** Toggle the live preview pane beside the editor for this note. */
export function togglePreviewSplit(noteId: string): void {
  withNoteActive(noteId, () => {
    const st = useStore.getState();
    st.setShowPreview(!st.showPreview);
  });
}

export function openSourceControl(): void {
  useStore.getState().setRightSidebarTab("git");
}

// ─── Links ─────────────────────────────────────────────────────────────────

export type LinkOpenMode = "default" | "tab" | "right" | "window";

/** Open a resolved wikilink target note in the chosen place. */
export function openNoteIn(noteId: string, mode: LinkOpenMode): void {
  if (mode === "tab") openInNewTab(noteId);
  else if (mode === "right") openToTheRight(noteId);
  else if (mode === "window") openNoteInNewWindow(noteId);
  else useStore.getState().openNoteRespectingSetting(noteId);
}

/** Create a note for an unresolved wikilink, write it to disk, and open it. */
export async function createNoteForLink(target: string): Promise<void> {
  const st = useStore.getState();
  const id = `${target.replace(/[/\\?%*:|"<>]/g, "-")}.md`;
  if (st.notes.some((n) => n.id === id)) {
    st.openNoteRespectingSetting(id);
    return;
  }
  const content = `# ${target}\n\n`;
  const now = Date.now();
  st.addNote({ id, title: target, content, path: id, wordCount: 0, createdAt: now, updatedAt: now, tags: [] });
  if (st.vaultPath) await writeNote(st.vaultPath, id, content).catch(console.error);
  useStore.getState().openNoteRespectingSetting(id);
}

/** Create an empty JSON Canvas in a folder and open it (Obsidian: "New canvas"). */
export async function createCanvasInFolder(folder: string): Promise<void> {
  const st = useStore.getState();
  if (!st.vaultPath) return;
  const path = nextUntitledPath(st.notes.map((n) => n.path), folder, "canvas");
  const content = `${JSON.stringify({ nodes: [], edges: [] }, null, 2)}\n`;
  try {
    await writeNote(st.vaultPath, path, content);
  } catch (err) {
    await appAlert(`Couldn't create canvas: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const now = Date.now();
  st.addNote({ id: path, title: "Untitled", content, path, wordCount: 0, createdAt: now, updatedAt: now, tags: [] });
  if (folder) st.ensureFoldersExpanded([folder]);
  useStore.getState().openNoteRespectingSetting(path);
}
