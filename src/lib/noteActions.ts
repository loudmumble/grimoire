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
import { renameNoteAndLinks, getLiveNoteContent, applyNoteContentChange, linkRepairWarning } from "@/lib/liveContent";
import { appPrompt, appConfirm, appAlert } from "@/components/ui/AppDialog";
import { openFolderPicker } from "@/components/ui/FolderPicker";
import { buildRenamedPath, openInDefaultAppFailed } from "@/lib/fileTypes";
import { openVersionHistory } from "@/components/ui/VersionHistory";
import { parseWikilinkTarget, resolveHeadingSection, resolveBlockById } from "@/lib/blockRefs";

// ─── Platform ────────────────────────────────────────────────────────────────

/** True on Android/iOS (Capacitor). Desktop-only items are hidden there. */
export function isMobilePlatform(): boolean {
  // The bridge is the source of truth on a device; data-platform="mobile" is
  // the same signal ContextMenu uses to render the bottom sheet, so the two
  // never disagree (and the mobile layout can be tested on desktop).
  if (typeof document !== "undefined" && document.documentElement.getAttribute("data-platform") === "mobile") return true;
  try {
    return getBridge().isMobile;
  } catch {
    return false;
  }
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

/** Locked notes (read-only toggle) must not be rewritten by menu actions. */
export function isNoteLocked(noteId: string): boolean {
  return useStore.getState().readOnlyNoteIds.includes(noteId);
}

/** True when the vault backend refused a create because the file exists. */
function isAlreadyExists(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("EEXIST") || msg.toLowerCase().includes("already exists");
}

/**
 * Create a file only if it doesn't exist yet. A plain write would replace a
 * file that sync or another app created before our note list caught up.
 */
async function createFileExclusive(vaultPath: string, path: string, content: string): Promise<void> {
  await invoke("create_file_exclusive", { vault: vaultPath, path, content });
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

/** Open a note in its own window; `line` scrolls it there (link #heading / #^block). */
export function openNoteInNewWindow(noteId: string, line?: number | null): void {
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
      ...(line != null ? { line: String(line) } : {}),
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
    const warning = linkRepairWarning("Renamed", await renameNoteAndLinks(st.vaultPath, note, newPath, newTitle, { syncUntitledHeading: true }));
    if (warning) await appAlert(warning);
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
    const warning = linkRepairWarning("Moved", await renameNoteAndLinks(vaultPath, note, newPath, note.title));
    if (warning) await appAlert(warning);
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
  if (isNoteLocked(note.id)) {
    await appAlert(`"${note.title}" is locked. Unlock it to merge another file into it.`);
    return;
  }
  // Only Markdown sources: a PDF, image or canvas would be appended as junk text.
  const others = st.notes.filter((n) => n.id !== note.id && isMarkdownPath(n.path));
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
    // The note may have been locked while the prompt or the reads were pending.
    if (isNoteLocked(note.id)) {
      await appAlert(`"${note.title}" was locked before the merge finished. Nothing was written.`);
      return;
    }
    await writeNote(vaultPath, note.path, merged);
    applyNoteContentChange(note.id, merged);
    useStore.getState().markSaved(note.id);
  } catch (err) {
    await appAlert(`Couldn't merge: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * A YAML scalar for a frontmatter value: plain when safe, otherwise
 * double-quoted (JSON strings are valid YAML). "#tag" would otherwise be a
 * comment and "a: b" would break the block.
 */
export function yamlScalar(v: string): string {
  return /^$|^[\s#&*!|>'"%@`[\]{},?-]|:(\s|$)|\s#|\s$|^(true|false|null|yes|no|on|off|~)$/i.test(v)
    ? JSON.stringify(v)
    : v;
}

/** Insert `key: value` into a note's frontmatter (creating it if needed). Pure. */
export function addFrontmatterProperty(content: string, key: string, value: string): string {
  const line = `${key}: ${yamlScalar(value)}`;
  // Closing "---" must be a whole line; the interior may be empty ("---\n---").
  const m = content.match(/^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/);
  if (m) {
    const existing = (m[1] ?? "").trimEnd();
    return `---\n${existing ? `${existing}\n` : ""}${line}\n---\n${content.slice(m[0].length)}`;
  }
  return `---\n${line}\n---\n\n${content}`;
}

export async function addNotePropertyWithPrompt(note: Note): Promise<void> {
  const vaultPath = useStore.getState().vaultPath;
  if (!vaultPath) return;
  if (isNoteLocked(note.id)) {
    await appAlert(`"${note.title}" is locked. Unlock it to add a property.`);
    return;
  }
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
  // The note may have been locked while the prompts were open.
  if (isNoteLocked(note.id)) return;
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
    void appAlert(openInDefaultAppFailed(note.path));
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

/** Open a note in the chosen place. */
export function openNoteIn(noteId: string, mode: LinkOpenMode): void {
  if (mode === "tab") openInNewTab(noteId);
  else if (mode === "right") openToTheRight(noteId);
  else if (mode === "window") openNoteInNewWindow(noteId);
  else useStore.getState().openNoteRespectingSetting(noteId);
}

/**
 * Open a wikilink the way a click does, keeping its #heading or #^block: the
 * note opens scrolled to that line in every place (tab, split pane, window).
 */
export async function openLinkTarget(rawTarget: string, mode: LinkOpenMode): Promise<void> {
  const parsed = parseWikilinkTarget(rawTarget);
  const st = useStore.getState();
  const note = parsed.target ? resolveLinkTarget(st.notes, parsed.target) : undefined;
  if (!note) return;
  if (!parsed.heading && !parsed.blockId) {
    openNoteIn(note.id, mode);
    return;
  }
  let live = st.noteContent.get(note.id) ?? note.content;
  if (!live) {
    await st.loadNoteContent(note.id);
    live = useStore.getState().noteContent.get(note.id) ?? "";
  }
  const line = (parsed.blockId ? resolveBlockById(live, parsed.blockId) : resolveHeadingSection(live, parsed.heading!))?.line;
  if (mode === "window") {
    openNoteInNewWindow(note.id, line);
  } else if (mode === "tab" || mode === "right") {
    // The editor showing this note (new tab or split pane) consumes the scroll.
    if (mode === "tab") openInNewTab(note.id);
    else openToTheRight(note.id);
    if (line != null) useStore.setState({ pendingScrollLine: line, pendingScrollNoteId: note.id });
  } else {
    useStore.getState().navigateToNote(note.id, line);
  }
}

/**
 * Create a note for an unresolved wikilink and open it. The file is created
 * only if absent (never replacing one that sync just added), and the note
 * is added and opened only after the write succeeded.
 */
export async function createNoteForLink(target: string): Promise<void> {
  const st = useStore.getState();
  const id = `${target.replace(/[/\\?%*:|"<>]/g, "-")}.md`;
  if (st.notes.some((n) => n.id === id)) {
    st.openNoteRespectingSetting(id);
    return;
  }
  const vaultPath = st.vaultPath;
  if (!vaultPath) return;
  const content = `# ${target}\n\n`;
  try {
    await createFileExclusive(vaultPath, id, content);
  } catch (err) {
    await appAlert(isAlreadyExists(err)
      ? `"${id}" already exists on disk. It will appear once the vault refreshes.`
      : `Couldn't create "${id}": ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  // The user switched vaults while the write was pending: the file belongs to
  // the old vault and shows up there on its next refresh.
  if (useStore.getState().vaultPath !== vaultPath) return;
  const now = Date.now();
  useStore.getState().addNote({ id, title: target, content, path: id, wordCount: 0, createdAt: now, updatedAt: now, tags: [] });
  useStore.getState().openNoteRespectingSetting(id);
}

/** Create an empty JSON Canvas in a folder and open it (Obsidian: "New canvas"). */
export async function createCanvasInFolder(folder: string): Promise<void> {
  const st = useStore.getState();
  const vaultPath = st.vaultPath;
  if (!vaultPath) return;
  const taken = st.notes.map((n) => n.path);
  const content = `${JSON.stringify({ nodes: [], edges: [] }, null, 2)}\n`;
  for (let attempt = 0; attempt < 20; attempt++) {
    const path = nextUntitledPath(taken, folder, "canvas");
    try {
      await createFileExclusive(vaultPath, path, content);
    } catch (err) {
      // A file the note list doesn't know about yet: try the next name.
      if (isAlreadyExists(err)) { taken.push(path); continue; }
      await appAlert(`Couldn't create canvas: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (useStore.getState().vaultPath !== vaultPath) return; // vault switched mid-write
    const now = Date.now();
    useStore.getState().addNote({ id: path, title: path.split("/").pop()!.replace(/\.canvas$/, ""), content, path, wordCount: 0, createdAt: now, updatedAt: now, tags: [] });
    if (folder) useStore.getState().ensureFoldersExpanded([folder]);
    useStore.getState().openNoteRespectingSetting(path);
    return;
  }
  await appAlert("Couldn't find a free name for the new canvas.");
}
