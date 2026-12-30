/**
 * The note/file menus, defined once and shared by every surface:
 *
 *   explorer  right-click a file in the sidebar
 *   tab       right-click a tab
 *   more      the note's "more options" (⋮) button
 *   editor    "File" section of the editor menu (Edit, Source and Vim modes)
 *   reading   "File" section of the Reading mode menu
 *
 * Item order and wording follow Obsidian's menus. Each item has a stable id;
 * src/components/menus/menuParitySpec.ts lists which ids each surface must
 * (and must not) show, and the tests hold every surface to it.
 */
import {
  FileText, ExternalLink, PanelRight, Copy, FolderInput, Bookmark, BookmarkMinus, Merge,
  FilePlus, FileDown, Search, Replace, ClipboardCopy, Link2, FolderOpen, History,
  GitFork, ArrowLeft, List, Navigation, MonitorPlay, FolderSearch, Pencil, Trash2,
  X, Pin, PinOff, BookOpen, Code2, PenLine, Waypoints, Table2, GitBranch,
  Send, CheckSquare, Plug,
} from "lucide-react";
import type { MenuItemDef } from "@/components/ContextMenu";
import { useStore, type Note, type EditorMode } from "@/store";
import { isCustomViewerFile } from "@/lib/fileTypes";
import { formatLabel } from "@/lib/connectors/automationPayloads";
import { sendNoteToOutboundTarget } from "@/lib/connectors/outboundDispatch";
import * as A from "@/lib/noteActions";
import { SEP } from "./menuModel";

const I = 14;

export type NoteMenuSurface = "explorer" | "tab" | "more" | "editor" | "reading";

export interface NoteMenuOptions {
  surface: NoteMenuSurface;
  note: Note;
  /** Android/iOS: hides items that only work on desktop. */
  mobile: boolean;
  starred: boolean;
  /** Tab surface: whether the tab is pinned. */
  pinned?: boolean;
  /** Current editor mode, so the view items can hide the active one. */
  editorMode?: EditorMode;
  /** Explorer: rename in place instead of a prompt. */
  onRenameInline?: () => void;
  /** Explorer: duplicate the file. */
  onMakeCopy?: () => void;
  /** Explorer: folder list already loaded by the sidebar. */
  folders?: string[];
  /** Explorer: Git items (stage, unstage, ignore). */
  gitItems?: MenuItemDef[];
  /** Tab: whether there are tabs to the right of this one. */
  hasTabsToRight?: boolean;
  /** Tab: whether other unpinned tabs are open. */
  hasOtherTabs?: boolean;
  /** More/tab: whether the live preview pane is open beside the editor. */
  showPreview?: boolean;
  /** Vim mode is editing this note: it has its own search, so Find/Replace are hidden. */
  vimActive?: boolean;
  /** The note is locked (read-only): items that rewrite its content are hidden. */
  locked?: boolean;
}

const isMarkdown = A.isMarkdownPath;

function copyPathSubmenu(note: Note, mobile: boolean): MenuItemDef {
  return {
    id: "file.copy-path",
    label: "Copy path",
    icon: <ClipboardCopy size={I} />,
    submenu: [
      { id: "file.copy-url", label: "Copy Grimoire URL", icon: <Link2 size={I} />, onClick: () => A.copyGrimoireUrl(note) },
      { id: "file.copy-vault-path", label: "Copy path from vault folder", icon: <FileText size={I} />, onClick: () => A.copyVaultPath(note) },
      { id: "file.copy-abs-path", label: "Copy system path", icon: <FolderOpen size={I} />, hidden: mobile, onClick: () => A.copyAbsolutePath(note) },
    ],
  };
}

function linkedViewSubmenu(note: Note, md: boolean): MenuItemDef {
  return {
    id: "file.linked-view",
    label: "Open linked view",
    icon: <Waypoints size={I} />,
    hidden: !md,
    submenu: [
      { id: "file.linked-view.backlinks", label: "Open backlinks", icon: <ArrowLeft size={I} />, onClick: () => A.openLinkedView(note.id, "backlinks") },
      { id: "file.linked-view.outgoing", label: "Open outgoing links", icon: <ExternalLink size={I} />, onClick: () => A.openLinkedView(note.id, "outgoing") },
      { id: "file.linked-view.graph", label: "Open local graph", icon: <GitFork size={I} />, onClick: () => A.openLinkedView(note.id, "graph") },
      { id: "file.linked-view.outline", label: "Open outline", icon: <List size={I} />, onClick: () => A.openLinkedView(note.id, "outline") },
      { id: "file.linked-view.properties", label: "Open file properties", icon: <Table2 size={I} />, onClick: () => A.openLinkedView(note.id, "properties") },
    ],
  };
}

/** View-mode switches from Obsidian's "more options" menu (current mode hidden). */
function viewModeItems(note: Note, mode: EditorMode | undefined, md: boolean): MenuItemDef[] {
  return [
    { id: "view.edit", label: "Editing view", icon: <PenLine size={I} />, hidden: !md || mode === "edit" || mode === undefined, onClick: () => A.setNoteViewMode(note.id, "edit") },
    { id: "view.read", label: "Reading view", icon: <BookOpen size={I} />, hidden: !md || mode === "read", onClick: () => A.setNoteViewMode(note.id, "read") },
    { id: "view.source", label: "Source mode", icon: <Code2 size={I} />, hidden: !md || mode === "source", onClick: () => A.setNoteViewMode(note.id, "source") },
  ];
}

function shareWebhookSubmenu(note: Note, md: boolean, mobile: boolean): MenuItemDef {
  const targets = (useStore.getState?.()?.outboundWebhooks ?? []).filter((t) => t.enabled);
  const openConnectors = () => {
    window.dispatchEvent(new CustomEvent("grimoire:open-settings", { detail: { category: "connectors" } }));
  };

  const submenu: MenuItemDef[] = targets.length > 0
    ? [
        ...targets.map((t) => ({
          id: `file.share-webhook.target.${t.id}`,
          label: `${t.name} (${t.mode === "tasks" ? "Tasks" : formatLabel(t.format)})`,
          icon: t.mode === "tasks" ? <CheckSquare size={I} /> : <Send size={I} />,
          onClick: () => { void sendNoteToOutboundTarget(note, t); },
        })),
        SEP,
        ...targets
          .filter((t) => t.mode !== "tasks")
          .map((t) => ({
            id: `file.share-webhook.tasks.${t.id}`,
            label: `Send Open Tasks → ${t.name}`,
            icon: <CheckSquare size={I} />,
            onClick: () => { void sendNoteToOutboundTarget(note, t, { modeOverride: "tasks" }); },
          })),
        SEP,
        {
          id: "file.share-webhook.configure",
          label: "Configure Webhooks & Zapier...",
          icon: <Plug size={I} />,
          onClick: openConnectors,
        },
      ]
    : [
        {
          id: "file.share-webhook.setup",
          label: "Connect Slack / Discord / Zapier...",
          icon: <Plug size={I} />,
          onClick: openConnectors,
        },
      ];

  return {
    id: "file.share-webhook",
    label: "Send to Webhook",
    icon: <Send size={I} />,
    hidden: !md || mobile,
    submenu,
  };
}

/** The file menu for a note. See the module comment for the surfaces. */
export function buildNoteFileMenu(o: NoteMenuOptions): MenuItemDef[] {
  const { note, mobile, starred, surface } = o;
  const md = isMarkdown(note.path);
  const viewer = isCustomViewerFile(note.path);
  const explorer = surface === "explorer";
  // Callers that don't pass `locked` (the explorer) still hide content rewrites.
  const locked = o.locked ?? A.isNoteLocked(note.id);

  const bookmark: MenuItemDef = {
    id: "file.bookmark",
    label: starred ? "Remove bookmark" : "Bookmark",
    icon: starred ? <BookmarkMinus size={I} /> : <Bookmark size={I} />,
    onClick: () => A.toggleBookmark(note.id),
  };
  const exportPdf: MenuItemDef = {
    id: "file.export-pdf",
    label: "Export to PDF...",
    icon: <FileDown size={I} />,
    disabled: viewer || !md,
    tooltip: viewer || !md ? "Only Markdown notes can be exported to PDF" : undefined,
    onClick: () => A.exportNoteToPdf(note.id),
  };
  const shareWebhook = shareWebhookSubmenu(note, md && !viewer, mobile);
  const rename: MenuItemDef = {
    id: "file.rename",
    label: "Rename...",
    icon: <Pencil size={I} />,
    onClick: () => (explorer && o.onRenameInline ? o.onRenameInline() : void A.renameNoteWithPrompt(note)),
  };
  const del: MenuItemDef = {
    id: "file.delete",
    label: explorer ? "Delete" : "Delete file",
    icon: <Trash2 size={I} />,
    destructive: true,
    onClick: () => { void A.deleteNoteWithConfirm(note); },
  };
  const move: MenuItemDef = {
    id: "file.move",
    label: "Move file to...",
    icon: <FolderInput size={I} />,
    onClick: () => { void A.moveNoteWithPicker(note, o.folders); },
  };
  const merge: MenuItemDef = {
    id: "file.merge",
    label: "Merge entire file with...",
    icon: <Merge size={I} />,
    hidden: !md || locked,
    onClick: () => { void A.mergeNoteWithPrompt(note); },
  };
  const system: MenuItemDef[] = [
    { id: "file.open-default-app", label: "Open in default app", icon: <MonitorPlay size={I} />, onClick: () => { void A.openInDefaultApp(note); } },
    { id: "file.show-in-explorer", label: "Show in system explorer", icon: <FolderSearch size={I} />, hidden: mobile, onClick: () => { void A.showInSystemExplorer(note.path); } },
  ];

  if (explorer) {
    return [
      { id: "open.new-tab", label: "Open in new tab", icon: <FileText size={I} />, onClick: () => A.openInNewTab(note.id) },
      { id: "open.right", label: "Open to the right", icon: <PanelRight size={I} />, onClick: () => A.openToTheRight(note.id) },
      { id: "open.window", label: "Open in new window", icon: <ExternalLink size={I} />, hidden: mobile, onClick: () => A.openNoteInNewWindow(note.id) },
      SEP,
      { id: "file.make-copy", label: "Make a copy", icon: <Copy size={I} />, hidden: !o.onMakeCopy, onClick: () => o.onMakeCopy?.() },
      move,
      bookmark,
      merge,
      SEP,
      exportPdf,
      shareWebhook,
      SEP,
      copyPathSubmenu(note, mobile),
      SEP,
      ...system,
      ...(o.gitItems?.length ? [SEP, ...o.gitItems] : []),
      SEP,
      rename,
      del,
    ];
  }

  // tab / more / editor / reading: Obsidian's note ("more options") menu.
  return [
    ...(surface === "more" || surface === "tab" ? viewModeItems(note, o.editorMode, md && !viewer) : []),
    SEP,
    ...(surface === "more" || surface === "tab"
      ? [
          { id: "layout.split-right", label: "Split right", icon: <PanelRight size={I} />, onClick: () => A.openToTheRight(note.id) },
          {
            id: "layout.preview",
            label: o.showPreview ? "Close preview" : "Open preview side by side",
            icon: <BookOpen size={I} />,
            hidden: !md || viewer,
            onClick: () => A.togglePreviewSplit(note.id),
          },
          { id: "open.window", label: "Open in new window", icon: <ExternalLink size={I} />, hidden: mobile, onClick: () => A.openNoteInNewWindow(note.id) },
          SEP,
        ]
      : []),
    rename,
    move,
    bookmark,
    merge,
    { id: "file.add-property", label: "Add file property", icon: <FilePlus size={I} />, hidden: !md || locked, onClick: () => { void A.addNotePropertyWithPrompt(note); } },
    SEP,
    exportPdf,
    shareWebhook,
    SEP,
    { id: "file.find", label: "Find...", icon: <Search size={I} />, shortcut: "Ctrl+F", hidden: viewer || o.vimActive, onClick: () => A.openFindBar(note.id, false) },
    { id: "file.replace", label: "Replace...", icon: <Replace size={I} />, shortcut: "Ctrl+H", hidden: viewer || !md || o.vimActive, onClick: () => A.openFindBar(note.id, true) },
    SEP,
    copyPathSubmenu(note, mobile),
    SEP,
    { id: "file.version-history", label: "Open version history", icon: <History size={I} />, onClick: () => A.openNoteVersionHistory(note) },
    { id: "file.source-control", label: "Open source control", icon: <GitBranch size={I} />, hidden: surface !== "more" && surface !== "tab", onClick: () => A.openSourceControl() },
    linkedViewSubmenu(note, md),
    SEP,
    { id: "file.reveal", label: "Reveal file in navigation", icon: <Navigation size={I} />, onClick: () => A.revealInNavigation(note) },
    ...system,
    SEP,
    del,
  ];
}

/** Right-click on a tab: Obsidian's tab items, then the note menu. */
export function buildTabMenu(o: NoteMenuOptions): MenuItemDef[] {
  const { note, pinned } = o;
  return [
    { id: "tab.close", label: "Close", icon: <X size={I} />, shortcut: "Ctrl+W", onClick: () => A.closeTabForce(note.id) },
    { id: "tab.close-others", label: "Close others", disabled: o.hasOtherTabs === false, onClick: () => A.closeOtherTabs(note.id) },
    { id: "tab.close-right", label: "Close tabs to the right", disabled: o.hasTabsToRight === false, onClick: () => A.closeTabsToTheRight(note.id) },
    { id: "tab.close-all", label: "Close all", onClick: () => A.closeAllTabs() },
    SEP,
    {
      id: "tab.pin",
      label: pinned ? "Unpin" : "Pin",
      icon: pinned ? <PinOff size={I} /> : <Pin size={I} />,
      onClick: () => A.togglePinTab(note.id),
    },
    SEP,
    ...buildNoteFileMenu({ ...o, surface: "tab" }),
  ];
}

export type LinkAtPointer =
  /** `target` is the note name; `raw` keeps any #heading / #^block. */
  | { kind: "wikilink"; target: string; raw: string }
  | { kind: "url"; url: string };

/** The link under a right-click in rendered content (Edit or Reading mode). */
export function linkFromElement(el: Element | null): LinkAtPointer | null {
  if (!el) return null;
  const wiki = el.closest(".grimoire-wikilink");
  if (wiki) {
    const target = (wiki.getAttribute("data-target") ?? "").trim();
    const raw = (wiki.getAttribute("data-raw-target") ?? target).trim();
    if (target) return { kind: "wikilink", target, raw };
  }
  const href = el.closest("a")?.getAttribute("href") ?? "";
  if (/^https?:\/\//i.test(href)) return { kind: "url", url: href };
  return null;
}

/** Items for a link under the pointer (wikilink or web URL). */
export function buildLinkMenu(link: LinkAtPointer | null, notes: Note[], mobile: boolean): MenuItemDef[] {
  if (!link) return [];
  if (link.kind === "url") {
    return [
      { id: "link.open-url", label: "Open link", icon: <ExternalLink size={I} />, onClick: () => { window.open(link.url, "_blank"); } },
      { id: "link.copy-url", label: "Copy URL", icon: <Link2 size={I} />, onClick: () => A.copyText(link.url) },
      SEP,
    ];
  }
  const note = A.resolveLinkTarget(notes, link.target);
  if (!note) {
    return [
      { id: "link.create", label: `Create note "${link.target}"`, icon: <FilePlus size={I} />, onClick: () => { void A.createNoteForLink(link.target); } },
      { id: "link.copy", label: "Copy link", icon: <Link2 size={I} />, onClick: () => A.copyText(`[[${link.raw}]]`) },
      SEP,
    ];
  }
  return [
    { id: "link.open", label: "Open link", icon: <FileText size={I} />, onClick: () => { void A.openLinkTarget(link.raw, "default"); } },
    { id: "link.open-tab", label: "Open in new tab", icon: <FileText size={I} />, onClick: () => { void A.openLinkTarget(link.raw, "tab"); } },
    { id: "link.open-right", label: "Open to the right", icon: <PanelRight size={I} />, onClick: () => { void A.openLinkTarget(link.raw, "right"); } },
    { id: "link.open-window", label: "Open in new window", icon: <ExternalLink size={I} />, hidden: mobile, onClick: () => { void A.openLinkTarget(link.raw, "window"); } },
    { id: "link.copy", label: "Copy link", icon: <Link2 size={I} />, onClick: () => A.copyText(`[[${link.raw}]]`) },
    SEP,
  ];
}

/**
 * Tail of the editor and Reading mode menus: the full note menu under "File".
 * Export to PDF lives only inside that submenu, so it isn't listed twice.
 */
export function buildEditorFileItems(o: NoteMenuOptions): MenuItemDef[] {
  const file = buildNoteFileMenu(o);
  return [
    SEP,
    { id: `${o.surface}.file`, label: "File", icon: <FileText size={I} />, submenu: file },
  ];
}
