import React, { useEffect, useCallback, useRef, useState } from "react";
import { getCurrentWindow, invoke, watchDir } from "@/lib/bridge";
import { Pencil, BookOpen, Code2, Lock, Unlock, ArrowLeft, ArrowRight, Search as SearchIcon, PanelRight } from "lucide-react";
import { isImageFile } from "@/lib/fileTypes";
import { exportNoteAsHtml, exportNoteAsMarkdown } from "@/lib/export";
import { useStore, hydrateSecretsFromKeychain } from "@/store";
import type { EditorMode, Note } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { computeReadingVars } from "@/lib/readingStyle";
import { dropSelfWriteEchoes } from "@/lib/selfWriteEchoes";
import { openNoteInNewWindow as openNoteInNewWindowAction } from "@/lib/noteActions";
import { loadVault, readNote, writeNote as _writeNote, loadSnippets } from "@/lib/vault";
import { applyHljsTheme } from "@/lib/hljsTheme";
import { getActiveEditorView, getEditorViewForNote } from "@/components/editor/editorViewRef";
import { commitLiveEditorContent, getLiveNoteContent, refreshVaultMeta, installMetaBackfill, renameNoteAndLinks } from "@/lib/liveContent";
import {
  ancestorFolderPaths,
  buildUniqueRenamedPath,
  extractTitleFromHeading,
  isUntitledNotePath,
} from "@/lib/noteTitleSync";
import { extractNoteMeta, type NoteMeta } from "@/lib/noteMeta";
import { getActiveCmEditorView, getCmEditorViewForNote } from "@/components/editor/cmEditorViewRef";
import { TextSelection } from "@milkdown/prose/state";
import TemplatePickerHost, { openTemplatePicker } from "@/components/ui/TemplatePicker";
import { transcribeAudio } from "@/lib/aiClient";
import ReferencePane from "@/components/layout/ReferencePane";
import { streamChat } from "@/lib/aiClient";
import { buildGuardedTemplateMessages, type TemplateContext } from "@/lib/aiTemplates";
import { stripRemoteMarkdownImages } from "@/lib/security";
import { processTemplate as processNoteTemplate, localDateString } from "@/lib/templateEngine";
import { useToast } from "@/components/ui/Toast";
import { captureActiveSelection, type CapturedSelection } from "@/lib/activeSelection";
import AIPresetsPickerModal from "@/components/ui/AIPresetsPickerModal";
import ConflictMergeModal, { type ConflictMergeTarget } from "@/components/ui/ConflictMergeModal";
import VoiceCaptureModal from "@/components/ui/VoiceCaptureModal";
import {
  useConnectorRuntime,
  stopAllConnectorServers,
  appendToDailyNoteSerialized,
  createExclusiveNote,
} from "@/lib/connectors/connectorRuntime";
import { triggerAutoTagWebhooks } from "@/lib/connectors/outboundDispatch";
import type { SettingsCategory } from "@/components/SettingsModal";

// Wrapper that tracks self-writes to suppress file watcher false positives.
// Paths we saved recently, so the watcher can skip just their echoes.
const recentSelfWrites = new Map<string, number>();
// Per-note record of the exact bytes WE last wrote to disk. When a watcher or
// Grip-sync event later reports the file changed, content matching this is our
// own save echoing back — NOT an external edit — even if the editor has since
// moved on to newer unsaved text. Without this, continuously editing a note
// (save V0 → keep typing → V0 echoes back while memory holds V1) was wrongly
// treated as a conflict and spawned a junk ".conflict-…" sidecar on every save.
const lastWrittenContent = new Map<string, string>();
const autoIndexTimers = new Map<string, ReturnType<typeof setTimeout>>();
const autoRenameInFlight = new Set<string>();

async function writeNote(vaultPath: string, notePath: string, content: string) {
  recentSelfWrites.set(notePath, Date.now());
  lastWrittenContent.set(notePath, content);
  const res = await _writeNote(vaultPath, notePath, content);

  const st = useStore.getState();
  if (st.autoIndexEmbeddings && notePath.endsWith(".md")) {
    const prev = autoIndexTimers.get(notePath);
    if (prev) clearTimeout(prev);
    autoIndexTimers.set(
      notePath,
      setTimeout(() => {
        autoIndexTimers.delete(notePath);
        const cur = useStore.getState();
        if (!cur.autoIndexEmbeddings || cur.vaultPath !== vaultPath) return;
        invoke("index_note", {
          vault: vaultPath,
          path: notePath,
          ollamaUrl: cur.embedAI.provider.baseUrl,
          embedModel: cur.embedAI.model,
        }).catch(() => { /* best-effort background indexing */ });
      }, 5000),
    );
  }
  return res;
}

/**
 * If a newly created `Untitled*.md` note now has a non-default `# Heading` on
 * save, rename it on disk (collision-safe) and update the store while
 * suppressing watcher echoes. Returns the resulting noteId (new or unchanged).
 */
async function maybeAutoRenameUntitledNote(
  vp: string,
  noteId: string,
  savedContent: string,
): Promise<string> {
  if (!vp || !noteId || autoRenameInFlight.has(noteId)) return noteId;
  const state = useStore.getState();
  if (state.vaultPath !== vp) return noteId;
  const note = state.notes.find((n) => n.id === noteId);
  if (!note || !isUntitledNotePath(note.path)) return noteId;

  const desiredTitle = extractTitleFromHeading(savedContent);
  if (!desiredTitle) return noteId;

  const { path: newPath, title: newTitle } = buildUniqueRenamedPath(
    note.path,
    desiredTitle,
    state.notes.filter((n) => n.id !== note.id).map((n) => n.path),
  );
  if (newPath === note.path) return noteId;

  autoRenameInFlight.add(noteId);
  try {
    recentSelfWrites.set(note.path, Date.now());
    recentSelfWrites.set(newPath, Date.now());
    lastWrittenContent.set(newPath, savedContent);
    lastWrittenContent.delete(note.path);
    const oldIdxTimer = autoIndexTimers.get(note.path);
    if (oldIdxTimer) {
      clearTimeout(oldIdxTimer);
      autoIndexTimers.delete(note.path);
    }
    await renameNoteAndLinks(vp, note, newPath, newTitle);
    return newPath;
  } catch (err) {
    console.warn(`Auto-rename failed for "${note.path}" -> "${newPath}":`, err);
    return noteId;
  } finally {
    autoRenameInFlight.delete(noteId);
  }
}

// Returns true if a conflict sidecar derived from `originalPath` already holds
// byte-identical content (e.g. the Grip server already preserved this version,
// or a prior cycle did). keep-both must never LOSE data, but it also shouldn't
// litter identical copies (F4).
async function conflictSidecarExists(
  vaultPath: string,
  notes: { path: string }[],
  originalPath: string,
  content: string,
  readNote: (vault: string, path: string) => Promise<string>,
): Promise<boolean> {
  const slash = originalPath.lastIndexOf("/");
  const dir = slash >= 0 ? originalPath.slice(0, slash + 1) : "";
  const base = slash >= 0 ? originalPath.slice(slash + 1) : originalPath;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const prefix = `${dir}${stem}.conflict-`;
  for (const n of notes) {
    if (!n.path.startsWith(prefix)) continue;
    try {
      if ((await readNote(vaultPath, n.path)) === content) return true;
    } catch {
      // Unreadable sidecar — ignore and keep checking the rest.
    }
  }
  return false;
}
import { loadPlugin, loadVaultPlugins, unloadAllPlugins } from "@/lib/plugins";
import { wordCountPlugin } from "@/plugins/wordCount";
import { calendarPlugin } from "@/plugins/calendar";
import { vimModePlugin } from "@/plugins/vimMode";
import { grimoireQueryPlugin } from "@/plugins/grimoireQuery";
import { excalidrawPlugin } from "@/plugins/excalidraw";
import Sidebar from "@/components/sidebar/Sidebar";
import GrimoireEditor from "@/components/editor/GrimoireEditor";
const ExcalidrawView = React.lazy(() => import("@/components/editor/ExcalidrawView"));
const ImageViewer = React.lazy(() => import("@/components/editor/ImageViewer"));
const CanvasView = React.lazy(() => import("@/components/editor/CanvasView"));
const PdfViewer = React.lazy(() => import("@/components/editor/PdfViewer"));
const HtmlViewer = React.lazy(() => import("@/components/editor/HtmlViewer"));
const FileRecoveryModal = React.lazy(() => import("@/components/ui/FileRecoveryModal"));
const QuickCaptureModal = React.lazy(() => import("@/components/ui/QuickCaptureModal"));

import { isCustomViewerFile, isHtmlFile, isMarkdownFile } from "@/lib/fileTypes";
import {
  enqueueHtmlWrite,
  writeHtmlWithConflictCheck,
  cancelHtmlViewerTimers,
  bumpHtmlWriteEpoch,
  setHtmlBaseline,
} from "@/lib/htmlWriteQueue";
import FileDrop from "@/components/editor/FileDrop";
import FrontmatterEditor from "@/components/editor/FrontmatterEditor";
import RightSidebar from "@/components/layout/RightSidebar";
import LeftRibbon from "@/components/layout/LeftRibbon";
import HomeDashboard from "@/components/layout/HomeDashboard";
import TabBar from "@/components/layout/TabBar";
import TitleBar from "@/components/layout/TitleBar";
import { loadVaultSettings, saveVaultSettings } from "@/lib/vaultSettings";
const GraphView = React.lazy(() => import("@/components/graph/GraphView"));
const KanbanView = React.lazy(() => import("@/components/kanban/KanbanView"));
import CommandPalette from "@/components/CommandPalette";
const SettingsModal = React.lazy(() => import("@/components/SettingsModal"));
const ConflictCleanup = React.lazy(() => import("@/components/ConflictCleanup"));
import PrivacyGlassesStyles from "@/components/editor/PrivacyGlasses";
import StatusIndicators from "@/components/layout/StatusIndicators";
import NoteActionsMenu from "@/components/layout/NoteActionsMenu";
import VaultSearch from "@/components/VaultSearch";
import SpellcheckContextMenu from "@/components/SpellcheckContextMenu";
import ErrorBoundary from "@/components/ui/ErrorBoundary";
import ResizeHandle from "@/components/layout/ResizeHandle";
import LinkPreview from "@/components/editor/LinkPreview";
import PluginTrustBanner from "@/components/layout/PluginTrustBanner";
import AppDialogHost, { appPrompt, appAlert, appConfirm } from "@/components/ui/AppDialog";
import FolderPickerHost from "@/components/ui/FolderPicker";
import VersionHistoryHost from "@/components/ui/VersionHistory";
const PdfExportDialog = React.lazy(() => import("@/components/ui/PdfExportDialog"));
import WelcomeScreen from "@/components/layout/WelcomeScreen";
import MobileNavBar from "@/components/layout/MobileNavBar";
import MobileDrawer from "@/components/layout/MobileDrawer";
import MobileFolderPicker from "@/components/layout/MobileFolderPicker";
import MobileBottomSheet from "@/components/layout/MobileBottomSheet";
import MobileFab from "@/components/layout/MobileFab";
import { getBridge } from "@/lib/bridge";
import { connectGripSync } from "@/lib/gripSync";
import { buildConflictPath } from "@/lib/conflictPath";
import { onEdgeSwipe, installLongPressContextMenu } from "@/lib/gestures";

const NOTE_TEMPLATES: Record<string, { title: string; content: string }> = {
  blank: { title: "Untitled", content: "# Untitled\n\n" },
  meeting: {
    title: "Meeting Notes",
    content: `# Meeting Notes\n\n**Date:** {{date}}\n**Attendees:** \n\n## Agenda\n\n- \n\n## Notes\n\n## Action Items\n\n- [ ] \n`,
  },
  project: {
    title: "New Project",
    content: `# New Project\n\n## Overview\n\n## Goals\n\n- \n\n## Tasks\n\n- [ ] \n\n## Resources\n\n## Notes\n\n`,
  },
  research: {
    title: "Research Note",
    content: `# Research Note\n\n## Question / Hypothesis\n\n## Background\n\n## Findings\n\n## Sources\n\n- \n\n## Conclusions\n\n`,
  },
  zettel: {
    title: "Concept Note",
    content: `# Concept\n\n> One atomic idea per note.\n\n## The Idea\n\n## Why It Matters\n\n## Connections\n\n- [[  ]]\n\n## Sources\n\n`,
  },
  journal: {
    title: "Journal Entry",
    content: `# {{date}} — {{title}}\n\n## Today\n\n## Gratitude\n\n## Tomorrow\n\n`,
  },
};

// Thin wrapper over the shared template engine (supports custom date formats,
// offsets like {{date+1d}}, {{cursor}}, etc.). Returns just the text — callers
// that need the cursor offset use processTemplate directly.
function applyTemplateVars(content: string, title: string): string {
  return processNoteTemplate(content, { title }).content;
}

// ─── View Mode Selector (compact toggle for Reading / Source Edit) ──────────

function ViewModeSelector({
  editorMode,
  setEditorMode,
  isReadOnly,
  onToggleReadOnly,
}: {
  editorMode: EditorMode;
  setEditorMode: (v: EditorMode) => void;
  isReadOnly: boolean;
  onToggleReadOnly: () => void;
}) {
  const modes: { key: EditorMode; label: string; icon: React.ReactNode }[] = [
    { key: "edit", label: "Edit", icon: <Pencil size={12} /> },
    { key: "read", label: "Reading", icon: <BookOpen size={12} /> },
    { key: "source", label: "Source", icon: <Code2 size={12} /> },
  ];

  // If explicitly locked via read-only toggle, show that instead of the normal mode
  const effectiveMode: EditorMode = isReadOnly ? "read" : editorMode;

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 2, background: "var(--mantle)", borderRadius: 5, padding: 2 }}>
      {modes.map((m) => (
        <button
          key={m.key}
          onClick={() => {
            // If note is locked and they click a mode, unlock it first
            if (isReadOnly && m.key !== "read") onToggleReadOnly();
            setEditorMode(m.key);
          }}
          title={m.label}
          style={{
            display: "flex", alignItems: "center", gap: 3,
            fontSize: 10, padding: "2px 8px", borderRadius: 4, cursor: "pointer",
            border: "none",
            background: effectiveMode === m.key ? "var(--overlay)" : "transparent",
            color: effectiveMode === m.key ? "var(--text)" : "var(--muted)",
            fontWeight: effectiveMode === m.key ? 600 : 400,
            transition: "background 0.1s, color 0.1s",
          }}
        >
          {m.icon}
          {m.label}
        </button>
      ))}
      {/* Lock toggle */}
      <button
        onClick={onToggleReadOnly}
        title={isReadOnly ? "Unlock note" : "Lock note (read-only)"}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center",
          width: 22, height: 22, borderRadius: 4, cursor: "pointer",
          border: "none", padding: 0,
          background: isReadOnly ? "rgba(250,179,135,0.15)" : "transparent",
          color: isReadOnly ? "var(--peach)" : "var(--muted)",
          transition: "background 0.1s, color 0.1s",
        }}
      >
        {isReadOnly ? <Lock size={11} /> : <Unlock size={11} />}
      </button>
    </div>
  );
}

function App() {
  const [lockedVaultPath, setLockedVaultPath] = useState<string>("");
  const [fileRecoveryOpen, setFileRecoveryOpen] = useState(false);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const {
    vaultPath,
    vaultName,
    notes,
    activeNoteId,
    setVaultPath,
    setNotes,
    updateNote,
    addNote,
    markSaved,
    unsavedNoteIds,
    commandPaletteOpen,
    setCommandPaletteOpen,
    settingsOpen,
    setSettingsOpen,
    sidebarCollapsed,
    setSidebarCollapsed,
    theme,
    accentColor,
    fontFamily,
    graphViewOpen,
    kanbanViewOpen,
    pluginViews,
    pluginStatusItems,
    activePluginViewId,
    setActivePluginViewId,
    vimMode,
    activeTabId,
    navigateToNote,
    // New settings
    editorFontFamily,
    editorFontSize,
    lineHeight,
    editorPadding,
    interfaceFontSize,
    compactMode,
    spellCheck,
    readableLineLength,
    markdownFormatHighlighting,
    wordWrap,
    autoSaveEnabled,
    autoSaveInterval,
    showFrontmatter,
    readOnlyNoteIds,
    toggleReadOnly,
    editorMode,
    setEditorMode,
    privacyGlassesEnabled,
    setPrivacyGlassesEnabled,
    privacyBlurSidebar,
    setSidebarWidth,
    rightSidebarTab,
    setRightSidebarTab,
    setRightSidebarWidth,
    navigateBack,
    navigateForward,
    vaultLoading,
    getNoteContent,
    setNoteContent,
    setPendingRenameNoteId,
    disabledPlugins,
  } = useStore(useShallow((s) => ({
    vaultPath: s.vaultPath,
    vaultName: s.vaultName,
    notes: s.notes,
    activeNoteId: s.activeNoteId,
    setVaultPath: s.setVaultPath,
    setNotes: s.setNotes,
    updateNote: s.updateNote,
    addNote: s.addNote,
    markSaved: s.markSaved,
    setPendingRenameNoteId: s.setPendingRenameNoteId,
    unsavedNoteIds: s.unsavedNoteIds,
    commandPaletteOpen: s.commandPaletteOpen,
    setCommandPaletteOpen: s.setCommandPaletteOpen,
    settingsOpen: s.settingsOpen,
    setSettingsOpen: s.setSettingsOpen,
    sidebarCollapsed: s.sidebarCollapsed,
    setSidebarCollapsed: s.setSidebarCollapsed,
     theme: s.theme,
     accentColor: s.accentColor,
    fontFamily: s.fontFamily,
    graphViewOpen: s.graphViewOpen,
    kanbanViewOpen: s.kanbanViewOpen,
    pluginViews: s.pluginViews,
    pluginStatusItems: s.pluginStatusItems,
    activePluginViewId: s.activePluginViewId,
    setActivePluginViewId: s.setActivePluginViewId,
    vimMode: s.vimMode,
    activeTabId: s.activeTabId,
    navigateToNote: s.navigateToNote,
    editorFontFamily: s.editorFontFamily,
    editorFontSize: s.editorFontSize,
    lineHeight: s.lineHeight,
    editorPadding: s.editorPadding,
    interfaceFontSize: s.interfaceFontSize,
    compactMode: s.compactMode,
    spellCheck: s.spellCheck,
    readableLineLength: s.readableLineLength,
    markdownFormatHighlighting: s.markdownFormatHighlighting,
    wordWrap: s.wordWrap,
    autoSaveEnabled: s.autoSaveEnabled,
    autoSaveInterval: s.autoSaveInterval,
    showFrontmatter: s.showFrontmatter,
    readOnlyNoteIds: s.readOnlyNoteIds,
    toggleReadOnly: s.toggleReadOnly,
    editorMode: s.editorMode,
    setEditorMode: s.setEditorMode,
    privacyGlassesEnabled: s.privacyGlassesEnabled,
    setPrivacyGlassesEnabled: s.setPrivacyGlassesEnabled,
    privacyBlurSidebar: s.privacyBlurSidebar,
    setSidebarWidth: s.setSidebarWidth,
    rightSidebarTab: s.rightSidebarTab,
    setRightSidebarTab: s.setRightSidebarTab,
    setRightSidebarWidth: s.setRightSidebarWidth,
    navigateBack: s.navigateBack,
    navigateForward: s.navigateForward,
    vaultLoading: s.vaultLoading,
    getNoteContent: s.getNoteContent,
    setNoteContent: s.setNoteContent,
    disabledPlugins: s.disabledPlugins,
  })));
  const navigationIndex = useStore((s) => s.navigationIndex);
  const navigationHistory = useStore((s) => s.navigationHistory);
  const { addToast, removeToast } = useToast();
  // Stable handle to addToast so refreshExternallyChangedNotes can stay dep-free.
  const addToastRef = useRef(addToast);
  useEffect(() => { addToastRef.current = addToast; }, [addToast]);
  // Give notes added by bulk operations (folder copy/move, consolidation) their tags/tasks.
  useEffect(() => installMetaBackfill(), []);
  // Dedupe sync conflict sidecars by "<path>@<disk-mtime>" so repeated watcher
  // ticks for the same on-disk version don't spawn multiple copies.
  const conflictKeysRef = useRef<Set<string>>(new Set());
  const [showVaultPicker, setShowVaultPicker] = useState(false);
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [showPdfDialog, setShowPdfDialog] = useState(false);
  const [vaultSearchOpen, setVaultSearchOpen] = useState(false);
  const conflictCleanupOpen = useStore((s) => s.conflictCleanupOpen);
  const setConflictCleanupOpen = useStore((s) => s.setConflictCleanupOpen);

  // Apply theme and appearance settings to document root
  // Uses requestAnimationFrame to batch DOM mutations and avoid cascading repaints on focus recovery
  const prevThemeRef = useRef("");
  useEffect(() => {
    const key = `${theme}|${accentColor}|${fontFamily}|${editorFontFamily}|${editorFontSize}|${lineHeight}|${editorPadding}|${interfaceFontSize}|${compactMode}|${readableLineLength}|${markdownFormatHighlighting}|${wordWrap}|${spellCheck}`;
    if (key === prevThemeRef.current) return;
    prevThemeRef.current = key;

    requestAnimationFrame(() => {
      const root = document.documentElement;
      root.setAttribute("data-theme", theme);
      applyHljsTheme(theme);
      root.style.setProperty("--accent", `var(--${accentColor})`);
      // Resolve the accent to an "r, g, b" triple so alpha composites like
      // rgba(var(--accent-rgb), 0.2) follow the active theme instead of
      // hardcoded Catppuccin mauve.
      const accentHex = getComputedStyle(root).getPropertyValue(`--${accentColor}`).trim();
      const hexMatch = /^#?([0-9a-f]{6})$/i.exec(accentHex);
      if (hexMatch) {
        const n = parseInt(hexMatch[1], 16);
        root.style.setProperty("--accent-rgb", `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`);
      }
      root.style.setProperty("--interface-font-size", `${interfaceFontSize}px`);
      root.style.setProperty("--editor-line-height", `${lineHeight}`);
      root.style.setProperty("--editor-padding", `${editorPadding}px`);

      // UI font family (legacy — system/mono/serif)
      const uiFontMap: Record<string, string> = {
        system: "system-ui, -apple-system, sans-serif",
        mono: "'JetBrains Mono', 'Fira Code', monospace",
        serif: "Georgia, 'Times New Roman', serif",
      };
      root.style.setProperty("--ui-font", uiFontMap[fontFamily] ?? uiFontMap.system);

      // Editor font family
      const editorFontMap: Record<string, string> = {
        "System Default": "system-ui, -apple-system, sans-serif",
        "JetBrains Mono": "'JetBrains Mono', monospace",
        "Fira Code": "'Fira Code', monospace",
        "Source Code Pro": "'Source Code Pro', monospace",
        "Cascadia Code": "'Cascadia Code', monospace",
        "monospace": "monospace",
      };
      root.style.setProperty("--editor-font-family", editorFontMap[editorFontFamily] ?? editorFontMap["System Default"]);

      root.style.setProperty("--editor-font-size", `${editorFontSize}px`);

      // Compact mode
      root.style.setProperty("--compact-padding", compactMode ? "4px" : "8px");
      root.setAttribute("data-compact", compactMode ? "true" : "false");

      // Readable line length
      root.style.setProperty("--readable-max-width", readableLineLength ? "700px" : "100%");

      // Markdown formatting
      root.setAttribute("data-markdown-highlighting", markdownFormatHighlighting ? "true" : "false");

      // Word wrap
      root.style.setProperty("--editor-word-wrap", wordWrap ? "break-word" : "normal");
      root.style.setProperty("--editor-white-space", wordWrap ? "pre-wrap" : "pre");
    });
  }, [theme, accentColor, fontFamily, editorFontFamily, editorFontSize,
       lineHeight, editorPadding, interfaceFontSize, compactMode, readableLineLength, markdownFormatHighlighting, wordWrap, spellCheck]);

  // Reading-mode typography: mirrors the editor unless the user turned
  // "match editor" off in Settings > Editor > Reading mode.
  const readingStyle = useStore(useShallow((s) => ({
    editorFontSize: s.editorFontSize,
    lineHeight: s.lineHeight,
    readingMatchEditor: s.readingMatchEditor,
    readingFontSize: s.readingFontSize,
    readingLineHeight: s.readingLineHeight,
    readingParagraphSpacing: s.readingParagraphSpacing,
  })));
  useEffect(() => {
    const root = document.documentElement;
    for (const [k, v] of Object.entries(computeReadingVars(readingStyle))) root.style.setProperty(k, v);
  }, [readingStyle]);

  const saveTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Per-note counter bumped when a note's file changes on disk underneath us
  // (Grip sync, git pull, another editor). It is part of the editor key, so a
  // genuine external change remounts the editor with the fresh content —
  // without it the mounted Milkdown doc kept showing (and on the next
  // keystroke SAVING) the stale version, silently reverting the external
  // edit. Bumped only after the new content is in the store, only for notes
  // with no unsaved local edits, and only when the text actually differs —
  // so our own save-echoes never cause a remount/cursor jump.
  // Store-backed so any component (e.g. Version History restore) can force the
  // active editor to remount with fresh content, not just the sync path below.
  const externalVersions = useStore((s) => s.externalVersions);
  // Reference (split) pane: which note is shown beside the editor, and its width.
  const splitNoteId = useStore((s) => s.splitNoteId);
  const [splitWidth, setSplitWidth] = useState(440);

  // Active note comes from the tab system; fall back to legacy activeNoteId
  const effectiveNoteId = activeTabId ?? activeNoteId;
  const activeNote = notes.find((n) => n.id === effectiveNoteId) ?? null;

  // Flush pending content changes BEFORE reading activeNoteContent below, so a
  // note/mode switch seeds the remounting editor with the latest content.
  // Two distinct buffers can hold un-persisted edits at switch time:
  //   1. Milkdown's markdownUpdated listener is debounced 200ms — text typed in
  //      Edit mode within 200ms of the switch has NOT yet reached setNoteContent
  //      at all, so it lives only in the live ProseMirror doc. getActiveMarkdown()
  //      serializes that doc on demand (bypassing the debounce) for the OUTGOING
  //      note before its editor unmounts.
  //   2. setNoteContent's own 50ms debounce leaves just-committed text in the
  //      pending buffer; flushPendingContent() drains it.
  // Reading getNoteContent first (as this used to) handed the remounting
  // GrimoireEditor a stale value, which Milkdown re-seeds from defaultValueCtx
  // and auto-save then writes back to disk — silently dropping every edit made
  // since the last commit when swapping Edit↔Source or switching notes.
  const prevEditorKeyRef = useRef<string>("");
  const prevFlushNoteIdRef = useRef<string | null>(null);
  // editorMode==="read" is deliberately excluded from the key so that
  // Edit↔Reading transitions do NOT remount GrimoireEditor — keeping the
  // Milkdown instance alive preserves its undo history and cursor position.
  // Source mode still remounts (different key) since editing in both
  // simultaneously would cause content desync.
  const currentEditorKey = effectiveNoteId + String(editorMode === "source") + String(vimMode);
  if (prevEditorKeyRef.current && prevEditorKeyRef.current !== currentEditorKey) {
    // Pull the live (un-debounced) Milkdown doc for the OUTGOING note before its
    // editor unmounts. Keyed by note id (not focus) so a split-pane editor that
    // happens to be focused can't write its content into the wrong note.
    commitLiveEditorContent(prevFlushNoteIdRef.current);
    useStore.getState().flushPendingContent();
  }
  prevEditorKeyRef.current = currentEditorKey;
  prevFlushNoteIdRef.current = effectiveNoteId;

  const activeNoteContent = activeNote ? getNoteContent(activeNote.id) : "";
  const noteContentReady = useStore((s) => Boolean(activeNote && s.loadedNoteIds.has(activeNote.id)));
  const splitNoteContentReady = useStore((s) => Boolean(splitNoteId && s.loadedNoteIds.has(splitNoteId)));

  // Ensure content is loaded for the active note (handles persisted tabs on startup)
  // Large files (>500KB) are NOT auto-loaded — they freeze the IPC/JSON parser.
  // User clicks "Load" to explicitly open them.
  
  useEffect(() => {
    if (!effectiveNoteId || notes.length === 0 || noteContentReady) return;

    let safetyTimer: ReturnType<typeof setTimeout> | null = null;

    useStore.getState().loadNoteContent(effectiveNoteId).then(() => {
      if (safetyTimer) clearTimeout(safetyTimer);
    });

    safetyTimer = setTimeout(() => {
      const st = useStore.getState();
      if (!st.loadedNoteIds.has(effectiveNoteId)) {
        useStore.setState({
          loadedNoteIds: new Set([...st.loadedNoteIds, effectiveNoteId]),
        });
      }
    }, 10000);

    return () => { if (safetyTimer) clearTimeout(safetyTimer); };
  }, [effectiveNoteId, notes.length, noteContentReady]);

  // Load content for the split-pane note so its editor can mount.
  useEffect(() => {
    if (!splitNoteId || notes.length === 0 || splitNoteContentReady) return;
    useStore.getState().loadNoteContent(splitNoteId);
  }, [splitNoteId, notes.length, splitNoteContentReady]);

  const detectAllExtensions = useStore(useShallow((s) => s.detectAllExtensions));

  // Flush pending saves on window close (Ctrl+Q, Alt+F4, close button)
  const closingRef = useRef(false);
  // Closes the topmost open overlay on Android back; returns true if it closed
  // one. Reassigned every render (below) so it always sees fresh overlay state.
  const closeTopOverlayRef = useRef<() => boolean>(() => false);
  useEffect(() => {
    const timers = saveTimers.current;
    let unlisten: (() => void) | null = null;
    let mounted = true;
    getCurrentWindow().onCloseRequested(async (event) => {
      if (closingRef.current) return;

      // Android back button: close the topmost overlay instead of exiting the
      // app (settings, folder picker, drawer, etc.). Only when nothing is open
      // does back fall through to the normal save-and-exit path below.
      if (getBridge().isMobile && closeTopOverlayRef.current()) {
        event.preventDefault();
        return;
      }

      // Pull live, un-debounced content from any mounted WYSIWYG editor(s)
      // (main + split pane) BEFORE flushing/saving — otherwise a type-then-quit
      // within Milkdown's 200ms debounce saves stale content. Source/Vim modes
      // already reach the store synchronously, so these are no-ops there.
      {
        const s0 = useStore.getState();
        commitLiveEditorContent(s0.activeTabId ?? s0.activeNoteId);
        commitLiveEditorContent(s0.splitNoteId);
      }
      useStore.getState().flushPendingContent();
      const state = useStore.getState();
      const vp = state.vaultPath;

      const saves: Promise<void>[] = [];
      const savedIds = new Set<string>();

      const currentEffectiveNoteId = state.activeTabId ?? state.activeNoteId;

      const saveForClose = async (vault: string, filePath: string, contentToSave: string) => {
        if (isHtmlFile(filePath)) {
          await enqueueHtmlWrite(vault, filePath, async () => {
            await writeHtmlWithConflictCheck(vault, filePath, contentToSave);
            recentSelfWrites.set(filePath, Date.now());
            lastWrittenContent.set(filePath, contentToSave);
          });
          return;
        }
        await writeNote(vault, filePath, contentToSave);
        await maybeAutoRenameUntitledNote(vault, filePath, contentToSave);
      };

      if (vp && currentEffectiveNoteId) {
        const note = state.notes.find((n) => n.id === currentEffectiveNoteId);
        if (note && state.loadedNoteIds.has(currentEffectiveNoteId)) {
          // "" is a valid save; a missing entry means the text was never loaded.
          const contentToSave = state.noteContent.get(currentEffectiveNoteId);
          if (contentToSave !== undefined && (!isHtmlFile(note.path) || state.unsavedNoteIds.has(currentEffectiveNoteId))) {
            saves.push(saveForClose(vp, note.path, contentToSave));
          }
          savedIds.add(currentEffectiveNoteId);
        }
      }

      // Save other unsaved notes
      if (vp) {
        for (const noteId of state.unsavedNoteIds) {
          if (savedIds.has(noteId)) continue;
          const note = state.notes.find((n) => n.id === noteId);
          const content = state.noteContent.get(noteId);
          if (note && content !== undefined && state.loadedNoteIds.has(noteId)) {
            saves.push(saveForClose(vp, note.path, content));
          }
        }
      }

      if (saves.length > 0) {
        closingRef.current = true;
        event.preventDefault();
        const results = await Promise.allSettled(saves);
        const failed = results.filter((r) => r.status === "rejected");
        if (failed.length > 0) {
          // Never quit over a failed save — the unsaved text would be lost (P0-5).
          closingRef.current = false;
          invoke("window:cancel-close").catch(() => { /* not on this platform */ });
          console.error("Save on close failed:", failed);
          addToastRef.current?.(
            `${failed.length} note(s) could not be saved, so Grimoire stayed open. Copy your text elsewhere or fix the error, then close again.`,
            "error",
            12000,
          );
          return;
        }
        // Try close first, then force-destroy if it doesn't work (Wayland edge case)
        getCurrentWindow().close();
        setTimeout(() => {
          // If we're still alive after 2s, close() didn't work — force destroy
          getCurrentWindow().destroy().catch(() => {
            // Last resort: hard exit via process
            closingRef.current = false;
          });
        }, 2000);
        return;
      }

      // No saves: don't call preventDefault — window closes naturally
    }).then((fn) => {
      if (mounted) unlisten = fn;
      else fn(); // already cleaned up — immediately unlisten
    });

    return () => {
      mounted = false;
      unlisten?.();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  // Handle ?vault= query parameter for multi-window vault opening
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const vaultParam = params.get("vault");
    const nameParam = params.get("name");
    if (vaultParam && vaultParam !== vaultPath) {
      setVaultPath(vaultParam, nameParam || vaultParam.split(/[/\\]/).pop() || "Vault");
      useStore.getState().addRecentVault(vaultParam, nameParam || vaultParam.split(/[/\\]/).pop() || "Vault");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Hydrate API keys from OS keychain (safeStorage) and migrate any legacy plaintext keys
  useEffect(() => {
    void hydrateSecretsFromKeychain();
  }, []);

  // Load vault on startup if one was previously opened
  const [vaultLoadNonce, setVaultLoadNonce] = useState(0);
  const initialLoadDone = useRef(false);
  const initialUrlVaultRef = useRef<string | null>(
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("vault") : null,
  );
  const freshWindowPendingRef = useRef(
    typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("fresh") === "1" &&
      !new URLSearchParams(window.location.search).get("vault"),
  );
  useEffect(() => {
    if (freshWindowPendingRef.current) {
      freshWindowPendingRef.current = false;
      useStore.getState().setVaultPath("", "");
      setLockedVaultPath("");
      return;
    }
    if (initialUrlVaultRef.current) {
      if (vaultPath !== initialUrlVaultRef.current) {
        return; // Wait for ?vault= effect to switch vaultPath before acquiring a lock
      }
      initialUrlVaultRef.current = null;
    }
    if (!vaultPath) {
      setLockedVaultPath("");
      return;
    }
    initialLoadDone.current = false;
    setLockedVaultPath("");
    useStore.getState().setVaultLoading(true);

    const lockedVault = vaultPath;
    let acquired = false;
    let disposed = false;
    let metaScanTimer: ReturnType<typeof setTimeout> | null = null;
    let warmIndexTimer: ReturnType<typeof setTimeout> | null = null;

    // Acquire a per-vault lock BEFORE loading. The same notebook must never be
    // open (and thus auto-saving) in two instances at once — that risks
    // interleaved writes / SQLite contention. Different notebooks in separate
    // windows are fine. A crashed instance's stale lock is reclaimed here.
    const runLoad = invoke<{ ok: boolean; heldBy?: { pid: number; host: string }; reclaimed?: boolean }>(
      "vault:acquire-lock", { vault: lockedVault }
    ).then((lock) => {
      if (disposed) {
        if (lock?.ok) invoke("vault:release-lock", { vault: lockedVault }).catch(() => { /* best-effort */ });
        return;
      }
      if (!lock || !lock.ok) {
        setLockedVaultPath("");
        useStore.getState().setVaultLoading(false);
        const ownerDetail = lock?.heldBy
          ? ` (PID ${lock.heldBy.pid}${lock.heldBy.host ? ` on ${lock.heldBy.host}` : ""})`
          : "";
        addToastRef.current?.(
          `"${useStore.getState().vaultName || lockedVault}" is already open in another Grimoire window${ownerDetail} — close it there first.`,
          "error",
          9000,
        );
        // Back out so the user can open a different notebook instead.
        useStore.getState().setVaultPath("", "");
        return;
      }
      acquired = true;
      setLockedVaultPath(lockedVault);
      loadSnippets(lockedVault).catch(console.error);
      return loadVault(lockedVault, detectAllExtensions, useStore.getState().showHiddenFolders, useStore.getState().showHiddenFiles)
      .then(({ notes: loaded, folders }) => {
        initialLoadDone.current = true;
        useStore.getState().setVaultLoading(false);

        const prev = useStore.getState();
        const merged = loaded.map((n) => {
          if (prev.unsavedNoteIds.has(n.id) || prev.loadedNoteIds.has(n.id)) {
            const existing = prev.notes.find((e) => e.id === n.id);
            if (existing?.content) return { ...n, content: existing.content, tags: existing.tags, wordCount: existing.wordCount };
          }
          return n;
        });
        setNotes(merged);
        useStore.getState().setFolders(folders);
        

        // Immediately trigger loadNoteContent for the active tab — but skip
        // large files (>500KB) which freeze the IPC JSON parser on load.
        // Large files show a "Load Note" button instead.
        const state = useStore.getState();
        const noteId = state.activeTabId ?? state.activeNoteId;
        if (noteId && !state.loadedNoteIds.has(noteId)) {
          const note = state.notes.find((n) => n.id === noteId);
          if (note && (note.size ?? 0) > 500_000) {
            // Mark as loaded without content — shows large-file prompt
            useStore.setState((st) => ({
              loadedNoteIds: new Set([...st.loadedNoteIds, noteId]),
            }));
          } else {
            state.loadNoteContent(noteId);
          }
        }

        // Background: defer full-vault metadata scan slightly so initial paint
        // and active note load get full disk/IPC bandwidth first.
        metaScanTimer = setTimeout(() => {
          if (disposed) return;
          refreshVaultMeta(vaultPath)
            .catch((err) => { console.warn("scan_vault_meta failed:", err); });
        }, 600);

        // Lazily warm the Rust full-text search index after metadata scan
        // starts so the two full-vault disk scans don't contend on startup.
        if (getBridge().platform === "electron") {
          warmIndexTimer = setTimeout(() => {
            if (disposed) return;
            invoke("warm_search_index", { vault: vaultPath }).catch(() => { /* best-effort */ });
          }, 3500);
        }
      })
      .catch((err) => {
        console.error("loadVault failed:", err);
        useStore.getState().setVaultLoading(false);
      });
    }).catch((err) => {
      console.error("vault lock/acquire failed:", err);
      setLockedVaultPath("");
      useStore.getState().setVaultLoading(false);
    });
    void runLoad;

    return () => {
      disposed = true;
      setLockedVaultPath("");
      if (metaScanTimer) clearTimeout(metaScanTimer);
      if (warmIndexTimer) clearTimeout(warmIndexTimer);
      // Stop connector servers BEFORE releasing the per-vault lock so no
      // loopback server can continue reading/writing an unlocked vault.
      if (acquired) {
        void stopAllConnectorServers()
          .catch(() => { /* best-effort */ })
          .finally(() => {
            invoke("vault:release-lock", { vault: lockedVault }).catch(() => { /* best-effort */ });
          });
      }
    };
  }, [vaultPath, detectAllExtensions, setNotes, vaultLoadNonce]);

  useConnectorRuntime(Boolean(vaultPath) && lockedVaultPath === vaultPath);

  const createNewCanvas = useCallback(() => {
    const vp = useStore.getState().vaultPath;
    if (!vp) return;
    const name = `Canvas ${new Date().toISOString().slice(0, 10)}-${Date.now().toString(36).slice(-4)}.canvas`;
    const initial = JSON.stringify({ nodes: [], edges: [] }, null, 2) + "\n";
    void invoke("write_file", { vault: vp, path: name, content: initial }).then(() => {
      const now = Date.now();
      useStore.getState().addNote({
        id: name,
        title: name.replace(/\.canvas$/i, ""),
        content: initial,
        path: name,
        wordCount: 0,
        createdAt: now,
        updatedAt: now,
        tags: [],
      });
      useStore.getState().navigateToNote(name);
    });
  }, []);

  const createNewHtmlVisual = useCallback(() => {
    const vp = useStore.getState().vaultPath;
    if (!vp) return;
    const suffix =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().slice(0, 8)
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const name = `Visual ${new Date().toISOString().slice(0, 10)}-${suffix}.html`;
    const initial = `<!DOCTYPE html>
<html>
<head>
  <style>
    body { padding: 16px; }
    .card {
      background: var(--surface);
      border: 1px solid var(--overlay);
      border-radius: 8px;
      padding: 16px;
    }
    .bars { display: flex; align-items: flex-end; gap: 12px; height: 140px; margin-top: 12px; }
    .bar {
      flex: 1;
      background: var(--accent, #89b4fa);
      border-radius: 4px 4px 0 0;
      display: flex;
      align-items: flex-end;
      justify-content: center;
      padding-bottom: 6px;
      font-size: 11px;
      font-weight: 600;
      color: var(--bg, #1e1e2e);
    }
  </style>
</head>
<body>
  <div class="card">
    <h3 style="margin: 0 0 4px;">HTML Visual</h3>
    <div style="font-size: 12px; color: var(--muted);">Embed in any Markdown note with <code>![[${name}]]</code></div>
    <div class="bars">
      <div class="bar" style="height: 45%;">Q1</div>
      <div class="bar" style="height: 70%;">Q2</div>
      <div class="bar" style="height: 55%;">Q3</div>
      <div class="bar" style="height: 92%;">Q4</div>
    </div>
  </div>
</body>
</html>
`;
    void invoke("create_file_exclusive", { vault: vp, path: name, content: initial }).then(() => {
      if (useStore.getState().vaultPath !== vp) return;
      const now = Date.now();
      useStore.getState().addNote({
        id: name,
        title: name.replace(/\.html?$/i, ""),
        content: initial,
        path: name,
        wordCount: 0,
        createdAt: now,
        updatedAt: now,
        tags: [],
      });
      useStore.getState().navigateToNote(name);
    }).catch((err) => {
      console.error("Failed to create HTML visual:", err);
      addToastRef.current?.(`Could not create HTML visual: ${err instanceof Error ? err.message : String(err)}`, "error", 6000);
    });
  }, []);

  // Handle `grimoire://` URI & Global Quick Capture IPC events
  useEffect(() => {
    const api = (window as unknown as { electronAPI?: { on?: (ch: string, cb: (...args: unknown[]) => void) => () => void } }).electronAPI;
    if (typeof api?.on !== "function") return;

    const dispatchUriAction = (raw: unknown) => {
      if (!raw || typeof raw !== "object") return;
      const st = useStore.getState();
      if (!st.vaultPath || lockedVaultPath !== st.vaultPath) return;
      const act = raw as {
        action?: string;
        vault?: string;
        file?: string;
        line?: number;
        page?: number;
        append?: string;
        title?: string;
        content?: string;
        folder?: string;
      };

      // Honor explicit `vault` argument: never execute against the wrong vault
      if (act.vault) {
        const reqVault = act.vault.trim().toLowerCase();
        const activePathNorm = st.vaultPath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        const activeBase = activePathNorm.split("/").pop() ?? "";
        const activeName = (st.vaultName || "").trim().toLowerCase();
        if (reqVault !== activePathNorm && reqVault !== activeBase && reqVault !== activeName) {
          addToastRef.current?.(
            `Ignored grimoire:// URI targeting vault "${act.vault}" (active vault is "${st.vaultName || activeBase}").`,
            "error",
            6000,
          );
          return;
        }
      }

      if (act.action === "open" && act.file) {
        if (act.page && act.file.toLowerCase().endsWith(".pdf")) {
          try { sessionStorage.setItem(`grimoire:pdf-page:${act.file}`, String(act.page)); } catch { /* ignore */ }
        }
        st.navigateToNote(act.file, act.line);
      } else if (act.action === "daily") {
        const dateStr = localDateString();
        const dailyPath = `daily/${dateStr}.md`;
        if (act.append) {
          void appendToDailyNoteSerialized(st.vaultPath, act.append, dateStr)
            .then((p) => useStore.getState().navigateToNote(p))
            .catch((err) => addToastRef.current?.(`Daily capture failed: ${err instanceof Error ? err.message : String(err)}`, "error"));
        } else {
          st.navigateToNote(dailyPath);
        }
      } else if (act.action === "new" && act.title) {
        const baseRel = act.folder ? `${act.folder}/${act.title}.md` : `${act.title}.md`;
        const body = act.content ?? `# ${act.title}\n\n`;
        void createExclusiveNote(st.vaultPath, baseRel, body)
          .then((createdPath) => {
            const cur = useStore.getState();
            if (cur.vaultPath !== st.vaultPath) return;
            const now = Date.now();
            cur.addNote({
              id: createdPath,
              title: createdPath.split("/").pop()?.replace(/\.md$/i, "") ?? act.title!,
              content: body,
              path: createdPath,
              wordCount: 0,
              createdAt: now,
              updatedAt: now,
              tags: [],
            });
            cur.navigateToNote(createdPath);
          })
          .catch((err) => addToastRef.current?.(`URI new note failed: ${err instanceof Error ? err.message : String(err)}`, "error"));
      }
    };

    const unsubQc = api.on("app:quick-capture", () => setQuickCaptureOpen(true));
    const unsubUri = api.on("app:uri-action", dispatchUriAction);
    const unsubTarget = api.on("app:open-target", (raw: unknown) => {
      if (!raw || typeof raw !== "object") return;
      const t = raw as { vault?: string; noteId?: string };
      if (!t.noteId) return;
      const st = useStore.getState();
      if (!st.vaultPath) return;
      const norm = t.noteId.replace(/\\/g, "/").replace(/^\/+/, "");
      const existing = st.notes.find((n) => n.path === norm || n.id === norm);
      st.navigateToNote(existing ? existing.id : norm);
    });

    // Drain any `grimoire://` actions queued for this window once its vault lock is ready.
    if (vaultPath && lockedVaultPath === vaultPath) {
      void invoke<unknown[]>("app:drain-pending-uris")
        .then((queued) => {
          if (Array.isArray(queued)) {
            for (const item of queued) dispatchUriAction(item);
          }
        })
        .catch(() => { /* non-desktop or unavailable */ });
    } else {
      void invoke("app:uri-not-ready").catch(() => { /* non-desktop or unavailable */ });
    }

    return () => {
      void invoke("app:uri-not-ready").catch(() => { /* non-desktop or unavailable */ });
      unsubQc();
      unsubUri();
      unsubTarget();
    };
  }, [vaultPath, lockedVaultPath]);

  // Refresh open notes whose files changed on disk underneath us (Grip sync,
  // git pull, another editor). Without this, the noteContent map — which
  // getNoteContent prefers over notes[].content — kept serving the stale
  // version to the mounted editor, and the next keystroke saved that stale
  // doc over the external edit (verified live 2026-06-12 on three builds).
  //
  // Conflict policy = KEEP BOTH, never lose data:
  //   - Clean open note + disk changed  → load the disk version, remount editor.
  //   - Unsaved open note + disk changed → the user's local edits and the remote
  //     (disk) version diverge. The local edits stay in the editor; the remote
  //     version is written to a "<stem>.conflict-<device>-<ts>.<ext>" sidecar so
  //     the imminent local save can no longer clobber it. The user merges manually.
  // Content is compared textually so echoes of our own saves never trigger
  // a refresh, remount, or spurious conflict copy.
  const refreshExternallyChangedNotes = useCallback(async (freshNotes: Note[], prevNotes: Note[]) => {
    const state = useStore.getState();
    if (!state.vaultPath) return;
    // Commit any in-flight edit into the store BEFORE comparing in-memory vs
    // disk, so a just-typed keystroke can't slip past this check and then get
    // clobbered by the freshly-refreshed remote content. Two buffers: the live
    // Milkdown doc (markdownUpdated debounced 200ms) and setNoteContent's own
    // 50ms pending buffer.
    commitLiveEditorContent(state.activeTabId ?? state.activeNoteId);
    commitLiveEditorContent(state.splitNoteId);
    state.flushPendingContent();
    const prevById = new Map(prevNotes.map((o) => [o.id, o]));
    const changed = freshNotes.filter((n) => {
      if (!state.loadedNoteIds.has(n.id)) return false;
      const old = prevById.get(n.id);
      return !!old && (old.updatedAt !== n.updatedAt || old.size !== n.size);
    });
    for (const n of changed) {
      try {
        const fresh = await readNote(state.vaultPath, n.path);
        if (fresh === state.getNoteContent(n.id)) continue; // disk == current memory
        // Disk == a version WE wrote (our own save echoing back via the watcher
        // or Grip), even though the editor has since typed past it. This is the
        // common case and is NOT a conflict — never spawn a sidecar for it.
        if (fresh === lastWrittenContent.get(n.path)) continue;

        if (state.unsavedNoteIds.has(n.id)) {
          // Divergence with unsaved local edits: preserve the remote version.
          const dedupeKey = `${n.path}@${n.updatedAt}`;
          if (conflictKeysRef.current.has(dedupeKey)) continue;
          conflictKeysRef.current.add(dedupeKey);
          // Skip if this exact version is already preserved in a sidecar.
          if (await conflictSidecarExists(state.vaultPath, state.notes, n.path, fresh, readNote)) {
            continue;
          }
          const conflictPath = buildConflictPath(n.path, state.deviceId);
          await writeNote(state.vaultPath, conflictPath, fresh);
          setPendingConflict({
            noteId: n.id,
            notePath: n.path,
            conflictPath,
            localContent: state.getNoteContent(n.id),
            remoteContent: fresh,
          });
          addToastRef.current?.(
            `Sync conflict — kept both: ${conflictPath.split("/").pop()}`,
            "info",
            6000,
          );
          continue; // local edits remain in the editor untouched
        }

        // Clean note: adopt the disk version and remount the editor.
        useStore.setState((st) => {
          const noteContent = new Map(st.noteContent);
          noteContent.set(n.id, fresh);
          return { noteContent, noteMeta: new Map(st.noteMeta).set(n.id, extractNoteMeta(fresh)) };
        });
        const st = useStore.getState();
        if (n.id === (st.activeTabId ?? st.activeNoteId)) {
          // Content is in the store — now remount the editor so the fresh
          // text is parsed and displayed (mounted Milkdown never re-reads
          // its content prop). Background tabs remount naturally on switch.
          useStore.getState().bumpExternalVersion(n.id);
        }
      } catch (err) {
        console.warn(`External refresh failed for "${n.id}":`, err);
      }
    }

    // Keep vault-wide metadata current for notes that changed (or appeared)
    // on disk but were never opened — Tasks/Tags/Kanban read noteMeta (P1-1).
    const staleMeta = freshNotes.filter((n) => {
      if (state.loadedNoteIds.has(n.id) || !n.path.toLowerCase().endsWith(".md")) return false;
      const old = prevById.get(n.id);
      return !old || old.updatedAt !== n.updatedAt || old.size !== n.size;
    });
    if (staleMeta.length > 0) {
      const updates: [string, NoteMeta][] = [];
      for (const n of staleMeta) {
        try { updates.push([n.id, extractNoteMeta(await readNote(state.vaultPath, n.path))]); }
        catch { /* unreadable — leave old meta */ }
      }
      if (updates.length > 0) {
        useStore.setState((st) => {
          const noteMeta = new Map(st.noteMeta);
          for (const [id, meta] of updates) noteMeta.set(id, meta);
          return { noteMeta };
        });
      }
    }

    // KEEP BOTH on remote DELETE: a note that existed last cycle and still has
    // unsaved local edits, but has now vanished from disk (deleted on another
    // device via Grip, git, or another editor), would otherwise be dropped from
    // the tree along with its un-flushed edits — silent data loss (F3). Preserve
    // those edits in a "<stem>.conflict-<device>-<ts>" sidecar before the note
    // disappears. User-initiated deletes never reach here: deleteNote /
    // bulkDeleteNotes clear the id from unsavedNoteIds.
    const freshIds = new Set(freshNotes.map((n) => n.id));
    for (const id of state.unsavedNoteIds) {
      if (freshIds.has(id)) continue;                 // still on disk
      if (!state.loadedNoteIds.has(id)) continue;     // we don't truly have its content
      const prev = prevById.get(id);
      if (!prev) continue;                            // wasn't present before — not a delete
      const local = state.getNoteContent(id);
      if (!local) continue;
      const dedupeKey = `deleted:${id}`;
      if (conflictKeysRef.current.has(dedupeKey)) continue;
      conflictKeysRef.current.add(dedupeKey);
      try {
        // Skip if these exact edits are already preserved in a sidecar.
        if (await conflictSidecarExists(state.vaultPath, state.notes, prev.path, local, readNote)) {
          useStore.getState().markSaved(id);
          continue;
        }
        const recoveryPath = buildConflictPath(prev.path, state.deviceId);
        await writeNote(state.vaultPath, recoveryPath, local);
        addToastRef.current?.(
          `Note deleted elsewhere — kept your unsaved edits: ${recoveryPath.split("/").pop()}`,
          "info",
          8000,
        );
        // Clear the dirty flag so the close-save loop can't recreate the
        // original path; the edits now live safely in the sidecar.
        useStore.getState().markSaved(id);
      } catch (err) {
        console.warn(`Failed to preserve unsaved edits for deleted note "${id}":`, err);
      }
    }
  }, []);

  // Watch vault directory for external changes (git pull, CLI edits, other editors)
  // Delayed start: don't watch until initial load completes to avoid race conditions
  useEffect(() => {
    if (!vaultPath) return;
    let unwatchFn: (() => void) | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingDeltas: Array<{ event: string; path: string }> = [];
    let forceFullReload = false;

    const runFullReload = () => {
      loadVault(vaultPath, detectAllExtensions, useStore.getState().showHiddenFolders, useStore.getState().showHiddenFiles).then(({ notes: loaded, folders }) => {
        const state = useStore.getState();
        const prevNotes = state.notes;
        const merged = loaded.map((n) => {
          if (state.unsavedNoteIds.has(n.id) || state.loadedNoteIds.has(n.id)) {
            const existing = state.notes.find((e) => e.id === n.id);
            if (existing?.content) return { ...n, content: existing.content, tags: existing.tags, wordCount: existing.wordCount };
          }
          return n;
        });
        setNotes(merged);
        useStore.getState().setFolders(folders);
        // Open notes whose files changed externally get fresh content +
        // an editor remount; unsaved notes keep local edits.
        void refreshExternallyChangedNotes(loaded, prevNotes);
      }).catch(console.error);
    };

    // Wait for initial load before starting the watcher
    const startDelay = setTimeout(() => {
      watchDir(vaultPath, (rawDeltas) => {
        // Skip if initial load hasn't finished yet
        if (!initialLoadDone.current) return;
        // Drop only the echoes of our own recent saves. Skipping the whole
        // batch (the old behaviour) lost external changes that landed within
        // 3s of any save, e.g. a note created by sync right after Ctrl+S.
        const deltas = dropSelfWriteEchoes(rawDeltas, recentSelfWrites, Date.now());
        if (deltas === null) return;
        if (rawDeltas && rawDeltas.length > 0 && deltas.length === 0) return;

        if (!deltas || deltas.length === 0) {
          forceFullReload = true;
        } else {
          pendingDeltas.push(...deltas);
          if (pendingDeltas.length > 25) forceFullReload = true;
        }

        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          const batch = pendingDeltas;
          const doFull = forceFullReload;
          pendingDeltas = [];
          forceFullReload = false;

          // Fast path: small batch containing only in-place file "change"
          // events on notes we already track → refresh only those notes
          // instead of rescanning the entire vault.
          const state = useStore.getState();
          const noteById = new Map(state.notes.map((n) => [n.id, n]));
          const allTrackedChanges =
            !doFull &&
            batch.length > 0 &&
            batch.length <= 25 &&
            batch.every((d) => d.event === "change" && noteById.has(d.path));

          if (allTrackedChanges) {
            const uniquePaths = Array.from(new Set(batch.map((d) => d.path)));
            const nowMs = Date.now();
            const syntheticLoaded = state.notes.map((n) =>
              uniquePaths.includes(n.id) ? { ...n, updatedAt: Math.max(n.updatedAt + 1, nowMs) } : n,
            );
            void refreshExternallyChangedNotes(syntheticLoaded, state.notes);
            return;
          }

          runFullReload();
        }, 800);
      }, { delayMs: 500, recursive: true }).then((fn) => { unwatchFn = fn; })
        .catch((err: unknown) => console.warn("File watcher not available:", err));
    }, 3000); // 3-second delay before starting watcher
    return () => {
      clearTimeout(startDelay);
      unwatchFn?.();
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [vaultPath, detectAllExtensions, setNotes, refreshExternallyChangedNotes]);

  // Load plugins once when vault is available
  useEffect(() => {
    unloadAllPlugins();
    if (!disabledPlugins.includes(wordCountPlugin.id)) loadPlugin(wordCountPlugin, "builtin").catch(console.error);
    if (!disabledPlugins.includes(calendarPlugin.id)) loadPlugin(calendarPlugin, "builtin").catch(console.error);
    if (!disabledPlugins.includes(vimModePlugin.id)) loadPlugin(vimModePlugin, "builtin").catch(console.error);
    if (!disabledPlugins.includes(grimoireQueryPlugin.id)) loadPlugin(grimoireQueryPlugin, "builtin").catch(console.error);
    if (!disabledPlugins.includes(excalidrawPlugin.id)) loadPlugin(excalidrawPlugin, "builtin").catch(console.error);
    if (vaultPath) {
      loadVaultPlugins(vaultPath).catch(console.error);
    }
  }, [vaultPath, disabledPlugins]);

  // Vault-level settings persistence
  const isApplyingVaultSettings = useRef(false);
  useEffect(() => {
    if (!vaultPath) return;
    
    // 1. Load settings on vault switch
    async function initSettings() {
      isApplyingVaultSettings.current = true;
      const settings = await loadVaultSettings(vaultPath!);
      const store = useStore.getState();
      
      if (settings.theme) store.setTheme(settings.theme);
      if (settings.accentColor) store.setAccentColor(settings.accentColor);
      if (settings.fontFamily) store.setFontFamily(settings.fontFamily);
      if (settings.compactMode !== undefined) store.setCompactMode(settings.compactMode);
      if (settings.vimMode !== undefined) store.setVimMode(settings.vimMode);
      if (settings.tabStackingEnabled !== undefined) store.setTabStackingEnabled(settings.tabStackingEnabled);
      if (settings.outlineAutoScroll !== undefined) store.setOutlineAutoScroll(settings.outlineAutoScroll);
      if (settings.tasksAutoFollow !== undefined) store.setTasksAutoFollow(settings.tasksAutoFollow);
      store.setDefaultAttachmentFolder(settings.defaultAttachmentFolder ?? "");
      store.setExcludeAttachmentsFromSearch(settings.excludeAttachmentsFromSearch ?? true);
      
      // Short delay before allowing saves to avoid overwriting with stale state
      setTimeout(() => { isApplyingVaultSettings.current = false; }, 100);
    }
    initSettings();

    // 2. Subscribe to changes and save
    const unsub = useStore.subscribe((state, prevState) => {
      if (isApplyingVaultSettings.current) return;
      
      const relevantState = {
        theme: state.theme,
        accentColor: state.accentColor,
        fontFamily: state.fontFamily,
        compactMode: state.compactMode,
        vimMode: state.vimMode,
        tabStackingEnabled: state.tabStackingEnabled,
        outlineAutoScroll: state.outlineAutoScroll,
        tasksAutoFollow: state.tasksAutoFollow,
        defaultAttachmentFolder: state.defaultAttachmentFolder,
        excludeAttachmentsFromSearch: state.excludeAttachmentsFromSearch,
      };

      const prevRelevant = {
        theme: prevState.theme,
        accentColor: prevState.accentColor,
        fontFamily: prevState.fontFamily,
        compactMode: prevState.compactMode,
        vimMode: prevState.vimMode,
        tabStackingEnabled: prevState.tabStackingEnabled,
        outlineAutoScroll: prevState.outlineAutoScroll,
        tasksAutoFollow: prevState.tasksAutoFollow,
        defaultAttachmentFolder: prevState.defaultAttachmentFolder,
        excludeAttachmentsFromSearch: prevState.excludeAttachmentsFromSearch,
      };

      // Only save if one of the relevant aesthetic/behavioral fields changed
      if (JSON.stringify(relevantState) !== JSON.stringify(prevRelevant)) {
        saveVaultSettings(vaultPath, relevantState);
      }
    });

    return () => unsub();
  }, [vaultPath]);

  function openVault() {
    if (!showVaultPicker) {
      setShowVaultPicker(true);
    }
  }

  // "New Vault": name it, pick where it goes (desktop), create the folder with
  // a welcome note, then open it. The splash's New Vault button previously fell
  // back to openVault(), which is a no-op while the splash is already showing,
  // so clicking it did nothing.
  async function createNewVault() {
    const rawName = await appPrompt("Name for the new vault:", "My Vault");
    const name = rawName?.trim();
    if (!name) return;
    if (name === "." || name === ".." || /[\\/:*?"<>|]/.test(name)) {
      await appAlert('A vault name can\'t contain / \\ : * ? " < > |');
      return;
    }
    const bridge = getBridge();
    let parent = "";
    if (!bridge.isMobile) {
      const picked = await bridge.open({ directory: true, title: `Choose where to create "${name}"` });
      if (!picked) return;
      parent = Array.isArray(picked) ? picked[0] : picked;
    }
    try {
      const vaultDir = await invoke<string>("vault:create", { parent, name });
      await selectVault(vaultDir, name);
    } catch (err) {
      await appAlert(`Couldn't create the vault: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function selectVault(path: string, name: string) {
    const st = useStore.getState();
    if (!isMobile && st.openVaultsInNewWindow && st.vaultPath && path !== st.vaultPath) {
      st.addRecentVault(path, name);
      setShowVaultPicker(false);
      void invoke("window:new", { vault: path, name }).catch((err) => {
        console.error("Failed to open vault in new window:", err);
        addToastRef.current?.(`Couldn't open new window: ${err instanceof Error ? err.message : String(err)}`, "error", 5000);
      });
      return;
    }
    // Settle departing unsaved HTML drafts before switching vaults so they are
    // not dropped on HtmlViewer unmount or overwritten by a same-ID note in the new vault.
    if (st.vaultPath && path !== st.vaultPath) {
      const departingVault = st.vaultPath;
      const htmlFlushes: Promise<void>[] = [];
      for (const noteId of st.unsavedNoteIds) {
        if (st.readOnlyNoteIds.includes(noteId)) continue;
        const note = st.notes.find((n) => n.id === noteId);
        const draft = st.noteContent.get(noteId);
        if (note && isHtmlFile(note.path) && draft !== undefined) {
          cancelHtmlViewerTimers(departingVault, note.path);
          htmlFlushes.push(
            enqueueHtmlWrite(departingVault, note.path, async () => {
              await writeHtmlWithConflictCheck(departingVault, note.path, draft);
              const cur = useStore.getState();
              if (cur.vaultPath === departingVault && cur.noteContent.get(noteId) === draft) {
                cur.markSaved(noteId);
              }
            }),
          );
        }
      }
      if (htmlFlushes.length > 0) {
        try {
          await Promise.all(htmlFlushes);
        } catch (err) {
          addToastRef.current?.(
            `Could not save HTML draft before switching vaults: ${err instanceof Error ? err.message : String(err)}`,
            "error",
            5000,
          );
          return;
        }
      }
    }
    if (path === st.vaultPath) {
      setVaultLoadNonce((n) => n + 1);
    }
    setVaultPath(path, name);
    st.addRecentVault(path, name);
    setShowVaultPicker(false);
  }


  async function newNote() {
    if (!vaultPath) return openVault();
    const now = Date.now();

    // Determine folder based on newNoteLocation setting
    let folder = "";
    const state = useStore.getState();
    const currentNoteId = state.activeTabId ?? state.activeNoteId;
    if (state.newNoteLocation === "same-folder" && currentNoteId) {
      const currentNote = state.notes.find((n) => n.id === currentNoteId);
      if (currentNote?.path) {
        const lastSlash = currentNote.path.lastIndexOf("/");
        if (lastSlash > 0) {
          folder = currentNote.path.substring(0, lastSlash + 1);
        }
      }
    } else if (state.newNoteLocation === "specific-folder" && state.specificFolderPath) {
      folder = state.specificFolderPath + "/";
    }

    // Collision-safe Untitled naming
    let filename = "Untitled.md";
    let counter = 1;
    const allPaths = new Set(state.notes.map((n) => n.path));
    while (allPaths.has(folder + filename)) {
      counter++;
      filename = `Untitled-${counter}.md`;
    }
    const notePath = folder + filename;

    const note = {
      id: notePath,
      title: "Untitled",
      content: "# Untitled\n\n",
      path: notePath,
      tags: [],
      createdAt: now,
      updatedAt: now,
      wordCount: 0,
    };
    addNote(note);
    await writeNote(vaultPath, notePath, note.content);
    useStore.getState().ensureFoldersExpanded(ancestorFolderPaths(notePath, true));
    setPendingRenameNoteId(notePath);
    navigateToNote(notePath);
  }

  async function newDailyNote() {
    const st = useStore.getState();
    const vp = st.vaultPath;
    if (!vp) return openVault();
    const today = new Date();
    const dateStr = localDateString(today);
    const id = `daily/${dateStr}.md`;
    const existing = st.notes.find((n) => n.id === id || n.path === id);
    if (existing) {
      navigateToNote(existing.id);
      return;
    }

    // Carry forward incomplete tasks from the most recent prior daily note
    // (up to 14 days back, including live unsaved edits and indented subtasks).
    const { collectCarryForwardTasks } = await import("@/lib/taskToggle");
    const carryList = await collectCarryForwardTasks(vp, dateStr);
    const carrySection = carryList.length > 0
      ? `## Carried Over\n\n${carryList.join("\n")}\n\n`
      : "";
    const now = Date.now();
    const rawContent = `# {{date}}\n\n${carrySection}## Journal\n\n## Tasks\n\n- [ ] \n\n## Notes\n\n`;
    const content = applyTemplateVars(rawContent, dateStr);
    const note = { id, title: dateStr, content, path: id, tags: ["daily"], createdAt: now, updatedAt: now, wordCount: 0 };
    addNote(note);
    await writeNote(vp, id, content);
    navigateToNote(id);
  }

  function exportPdf() {
    if (!activeNote) return;
    setShowPdfDialog(true);
  }

  const handlePdfExport = useCallback(async (settings: import("@/components/ui/PdfExportDialog").PdfExportSettings, filePath: string) => {
    if (!activeNote || !vaultPath) return;
    const { buildPdfHtml } = await import("@/lib/export");
    const finalContent = await getLiveNoteContent(vaultPath, activeNote).catch(
      () => getNoteContent(activeNote.id) || activeNote.content || "",
    );

    const html = buildPdfHtml(activeNote, finalContent, settings.includeTitle, markdownFormatHighlighting);
    await invoke("export_pdf", {
      htmlContent: html,
      outputPath: filePath,
      pageSize: settings.pageSize,
      landscape: settings.landscape,
      marginType: settings.marginType,
      marginTop: settings.marginTop,
      marginBottom: settings.marginBottom,
      marginLeft: settings.marginLeft,
      marginRight: settings.marginRight,
      scale: settings.scale,
    });
  }, [activeNote, vaultPath, getNoteContent, markdownFormatHighlighting]);

  // Export the note's LIVE text (incl. unsaved edits). activeNote.content is
  // "" for notes loaded from disk, which exported empty files (P1-1).
  async function noteWithLiveContent() {
    if (!activeNote || !vaultPath) return null;
    try {
      return { ...activeNote, content: await getLiveNoteContent(vaultPath, activeNote) };
    } catch (err) {
      addToastRef.current?.(`Couldn't read "${activeNote.title}" for export: ${err instanceof Error ? err.message : String(err)}`, "error", 8000);
      return null;
    }
  }

  async function exportHtml() {
    const note = await noteWithLiveContent();
    if (!note) return;
    await exportNoteAsHtml(note).catch((err) => {
      console.error(err);
      addToastRef.current?.(`HTML export failed: ${err instanceof Error ? err.message : String(err)}`, "error", 8000);
    });
  }

  async function exportMarkdown() {
    const note = await noteWithLiveContent();
    if (!note) return;
    await exportNoteAsMarkdown(note).catch((err) => {
      console.error(err);
      addToastRef.current?.(`Markdown export failed: ${err instanceof Error ? err.message : String(err)}`, "error", 8000);
    });
  }

  function openRandomNote() {
    // Notes only: the list also holds attachments, drawings and other files.
    const pool = notes.filter((n) => isMarkdownFile(n.path));
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick) navigateToNote(pick.id);
  }

  async function newNoteFromTemplate(templateKey: string) {
    if (!vaultPath) return openVault();
    const filename = `${Date.now()}.md`;
    const now = Date.now();

    // Determine path based on newNoteLocation setting
    let notePath = filename;
    const state = useStore.getState();
    const currentNoteId = state.activeTabId ?? state.activeNoteId;
    if (state.newNoteLocation === "same-folder" && currentNoteId) {
      const currentNote = state.notes.find((n) => n.id === currentNoteId);
      if (currentNote?.path) {
        const lastSlash = currentNote.path.lastIndexOf("/");
        if (lastSlash > 0) {
          notePath = `${currentNote.path.substring(0, lastSlash + 1)}${filename}`;
        }
      }
    } else if (state.newNoteLocation === "specific-folder" && state.specificFolderPath) {
      notePath = `${state.specificFolderPath}/${filename}`;
    }

    const { title, content: rawContent } = NOTE_TEMPLATES[templateKey] ?? NOTE_TEMPLATES.blank;
    const content = applyTemplateVars(rawContent, title);
    const note = { id: notePath, title, content, path: notePath, tags: [], createdAt: now, updatedAt: now, wordCount: 0 };
    addNote(note);
    await writeNote(vaultPath, notePath, content);
    useStore.getState().ensureFoldersExpanded(ancestorFolderPaths(notePath, true));
    setPendingRenameNoteId(notePath);
    navigateToNote(notePath);
  }

  // Insert markdown at the target note's editor cursor (or the focused editor
  // when targetNoteId is omitted). When targetNoteId is provided, checks that
  // note's CodeMirror view first so large notes forced into Source mode work
  // even when global editorMode is "edit".
  const insertMarkdownAtCursor = useCallback(async (
    md: string,
    cursorOffset: number | null = null,
    targetNoteId?: string,
    opts?: { allowLiveSelection?: boolean },
  ): Promise<boolean> => {
    const state = useStore.getState();
    const cm = targetNoteId
      ? getCmEditorViewForNote(targetNoteId)
      : (state.editorMode === "source" || state.vimMode || !isMarkdownFile(state.activeTabId ?? state.activeNoteId ?? "")
          ? getActiveCmEditorView() : null);
    if (cm) {
      if (targetNoteId && getCmEditorViewForNote(targetNoteId) !== cm) return false;
      const pos = cm.state.selection.main.from;
      cm.dispatch({
        changes: { from: pos, insert: md },
        selection: { anchor: pos + (cursorOffset ?? md.length) },
        scrollIntoView: true,
      });
      cm.focus();
      return true;
    }

    const view = targetNoteId ? getEditorViewForNote(targetNoteId) : getActiveEditorView();
    if (!view) return false;
    const capturedDoc = view.state.doc;
    const { from } = view.state.selection;
    const { marked } = await import("marked");
    const html = await marked.parse(md, { async: true });
    const { parseSanitizedHtml } = await import("./lib/sanitize");
    const wrapper = parseSanitizedHtml(html);
    const { DOMParser: PmDOMParser } = await import("prosemirror-model");
    // Revalidate that the bound view is still current after async conversion
    if (targetNoteId ? getEditorViewForNote(targetNoteId) !== view : getActiveEditorView() !== view) {
      return false;
    }
    if (!opts?.allowLiveSelection && view.state.doc !== capturedDoc) return false;
    const insertPos = opts?.allowLiveSelection ? view.state.selection.from : from;
    const slice = PmDOMParser.fromSchema(view.state.schema).parseSlice(wrapper);
    view.dispatch(view.state.tr.replaceRange(insertPos, insertPos, slice).scrollIntoView());
    view.focus();
    return true;
  }, []);

  // Insert a user-defined template (from the vault's "Templates" folder) at the
  // cursor in the target note, with its {{variables}} processed.
  const insertTemplate = useCallback(async (requestedNoteId?: string) => {
    const state = useStore.getState();
    const vp = state.vaultPath;
    if (!vp) return;
    const targetId = requestedNoteId ?? state.activeTabId ?? state.activeNoteId;
    const note = state.notes.find((n) => n.id === targetId);
    if (!note) { addToast?.("Open a note first to insert a template.", "info"); return; }
    if (state.readOnlyNoteIds.includes(note.id) || state.editorMode === "read") {
      addToast?.("Switch to Edit or Source mode to insert a template.", "info");
      return;
    }

    const templates = state.notes
      .filter((n) => /^templates\//i.test(n.path) && n.path.toLowerCase().endsWith(".md"))
      .map((n) => ({ path: n.path, title: n.title }));
    const chosen = await openTemplatePicker(templates);
    if (!chosen) return;

    const raw = await readNote(vp, chosen).catch(() => "");
    if (!raw) return;
    const after = useStore.getState();
    if (after.vaultPath !== vp) return;
    const currentActiveId = after.activeTabId ?? after.activeNoteId;
    const stillValidTarget = requestedNoteId
      ? currentActiveId === note.id || after.splitNoteId === note.id
      : currentActiveId === note.id;
    if (!stillValidTarget) return;
    if (after.readOnlyNoteIds.includes(note.id) || after.editorMode === "read") return;

    // Read selection from the note's live editor after the picker closes so a
    // disk reload while the picker was open cannot reinsert superseded text.
    const boundCm = getCmEditorViewForNote(note.id);
    const boundPm = boundCm ? null : getEditorViewForNote(note.id);
    const capturedSel = boundCm
      ? boundCm.state.sliceDoc(boundCm.state.selection.main.from, boundCm.state.selection.main.to)
      : boundPm
        ? boundPm.state.doc.textBetween(boundPm.state.selection.from, boundPm.state.selection.to, "\n")
        : "";
    const liveBody = await getLiveNoteContent(vp, note).catch(() => note.content ?? "");
    const { content: processed, cursorOffset } = processNoteTemplate(raw, {
      title: note.title,
      filename: note.path.split("/").pop() || note.path,
      selection: capturedSel,
      content: liveBody,
    });
    const inserted = await insertMarkdownAtCursor(processed, cursorOffset, note.id);
    if (!inserted) {
      addToast?.("Could not insert template because the target editor changed or is unavailable.", "info", 3500);
    }
  }, [addToast, insertMarkdownAtCursor]);

  useEffect(() => {
    const onInsertTemplate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ noteId?: string }>).detail;
      void insertTemplate(detail?.noteId);
    };
    window.addEventListener("grimoire:insert-template", onInsertTemplate);
    return () => window.removeEventListener("grimoire:insert-template", onInsertTemplate);
  }, [insertTemplate]);

  // Transcribe voice recording or audio file (local Whisper-compatible endpoint)
  // and insert the transcript at the cursor as a callout.
  const transcribeAudioToNote = useCallback(async () => {
    const state = useStore.getState();
    const activeId = state.activeTabId ?? state.activeNoteId;
    const note = state.notes.find((n) => n.id === activeId);
    if (!note) {
      addToast?.("Open a note first to insert a transcript.", "info");
      return;
    }
    if (state.readOnlyNoteIds.includes(note.id) || state.editorMode === "read") {
      addToast?.("Switch to Edit or Source mode to insert a transcript.", "info");
      return;
    }
    setVoiceCaptureTargetId(note.id);
    setVoiceCaptureOpen(true);
  }, [addToast]);

  // AI vault consolidation: one overview note per tag under consolidated/.
  const consolidateVaultByTag = useCallback(async () => {
    const state = useStore.getState();
    const vp = state.vaultPath;
    if (!vp) return;
    const { groupNotesForConsolidation, consolidateGroups } = await import("@/lib/consolidate");
    const sources = state.notes.map((n) => ({
      id: n.id, path: n.path, title: n.title, tags: state.noteMeta.get(n.id)?.tags ?? n.tags ?? [],
    }));
    const groups = groupNotesForConsolidation(sources);
    if (groups.length === 0) {
      addToast?.("Nothing to consolidate: no tag is used by two or more notes.", "info", 5000);
      return;
    }
    const list = groups.slice(0, 8).map((g) => `#${g.tag} (${g.notes.length})`).join(", ");
    const ok = await appConfirm(
      `Write ${groups.length} overview note${groups.length === 1 ? "" : "s"} to "consolidated/" using the agent model?\n\n` +
      `${list}${groups.length > 8 ? ", …" : ""}\n\nYour notes aren't changed; existing overviews for these tags are replaced.`,
    );
    if (!ok) return;
    const loadingId = addToast?.("Consolidating…", "loading");
    try {
      const res = await consolidateGroups(groups, {
        agent: state.agentAI,
        readContent: (s) => {
          const note = useStore.getState().notes.find((n) => n.id === s.id);
          if (!note) throw new Error("note gone");
          return getLiveNoteContent(vp, note);
        },
        writeFile: (rel, content) => writeNote(vp, rel, content),
      });
      if (loadingId) removeToast?.(loadingId);
      const st = useStore.getState();
      const { notes: loaded, folders } = await loadVault(vp, st.detectAllExtensions, st.showHiddenFolders, st.showHiddenFiles);
      st.setNotes(loaded);
      st.setFolders(folders);
      const failNote = res.failed.length ? ` ${res.failed.length} failed (${res.failed.map((f) => "#" + f.tag).join(", ")}).` : "";
      addToast?.(`Wrote ${res.written.length} overview note${res.written.length === 1 ? "" : "s"} to consolidated/.${failNote}`,
        res.failed.length ? "error" : "success", 7000);
    } catch (e) {
      if (loadingId) removeToast?.(loadingId);
      addToast?.(`Consolidation failed: ${String(e)}`, "error", 6000);
    }
  }, [addToast, removeToast]);

  const analyzeActiveNote = useCallback(async () => {
    const state = useStore.getState();
    const vp = state.vaultPath;
    const id = state.activeTabId ?? state.activeNoteId;
    const note = id ? state.notes.find((n) => n.id === id) : null;
    if (!note || !vp) {
      addToast?.("Open a markdown note to analyze.", "info", 4000);
      return;
    }
    if (!note.path.toLowerCase().endsWith(".md")) {
      addToast?.("AI analysis is only supported on markdown notes.", "info", 4000);
      return;
    }
    const content = await getLiveNoteContent(vp, note);
    if (!content.trim()) {
      addToast?.("Note is empty — nothing to analyze.", "info", 4000);
      return;
    }
    const loadingId = addToast?.(`Analyzing "${note.title}"…`, "loading");
    try {
      const { analyzeNoteContent, upsertAnalysisSection } = await import("@/lib/analyzeNote");
      const analysis = await analyzeNoteContent(content, state.agentAI, { title: note.title });
      if (loadingId) removeToast?.(loadingId);
      if (!analysis) {
        addToast?.("AI returned an empty analysis.", "error", 5000);
        return;
      }
      const st = useStore.getState();
      const latestNote = st.notes.find((n) => n.id === note.id);
      if (!latestNote) return;
      const latestContent = st.noteContent.get(note.id) ?? content;
      const updated = upsertAnalysisSection(latestContent, analysis);
      const words = updated.trim().split(/\s+/).filter(Boolean).length;
      st.updateNote(note.id, { content: updated, wordCount: words, updatedAt: Date.now() });
      st.forceSetNoteContent(note.id, updated);
      st.bumpExternalVersion(note.id);
      await writeNote(vp, latestNote.path, updated);
      addToast?.(`Updated AI Analysis in "${note.title}".`, "success", 4000);
    } catch (e) {
      if (loadingId) removeToast?.(loadingId);
      addToast?.(`Analysis failed: ${e instanceof Error ? e.message : String(e)}`, "error", 6000);
    }
  }, [addToast, removeToast]);

  // Open a note in a separate Tauri window
  const openNoteInNewWindow = useCallback((noteId: string) => {
    openNoteInNewWindowAction(noteId);
  }, []);

  const [settingsInitialCategory, setSettingsInitialCategory] = useState<SettingsCategory>("general");

  // Menus and Command Palette can jump straight to a Settings tab (e.g. "connectors")
  // or emit a status toast without prop drilling.
  useEffect(() => {
    const onOpenSettings = (e: Event) => {
      const cat = (e as CustomEvent<{ category?: SettingsCategory }>).detail?.category;
      setSettingsInitialCategory(cat ?? "general");
      useStore.getState().setSettingsOpen(true);
    };
    const onToast = (e: Event) => {
      const detail = (e as CustomEvent<{ message?: string; type?: "success" | "error" | "info"; duration?: number }>).detail;
      if (detail?.message) {
        addToastRef.current?.(detail.message, detail.type ?? "info", detail.duration ?? 4500);
      }
    };
    window.addEventListener("grimoire:open-settings", onOpenSettings);
    window.addEventListener("grimoire:toast", onToast);
    return () => {
      window.removeEventListener("grimoire:open-settings", onOpenSettings);
      window.removeEventListener("grimoire:toast", onToast);
    };
  }, []);

  // Menus ask for a PDF export by note id (components/menus/noteMenus.tsx):
  // make that note active, then open the export dialog for it.
  useEffect(() => {
    const onExportRequest = (e: Event) => {
      const noteId = (e as CustomEvent<{ noteId?: string }>).detail?.noteId;
      const st = useStore.getState();
      if (noteId && (st.activeTabId ?? st.activeNoteId) !== noteId) {
        if (!st.notes.some((n) => n.id === noteId)) return;
        if (st.openTabs.includes(noteId)) st.setActiveTab(noteId);
        else st.openTab(noteId);
      }
      setShowPdfDialog(true);
    };
    window.addEventListener("grimoire:export-pdf", onExportRequest);
    return () => window.removeEventListener("grimoire:export-pdf", onExportRequest);
  }, []);

  // Handle ?noteId= query parameter for multi-window support
  const notesLoaded = notes.length > 0;
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const noteId = params.get('noteId');
    // `line` comes from a link's #heading / #^block opened in a new window.
    const line = Number.parseInt(params.get('line') ?? '', 10);
    if (noteId && notesLoaded) {
      navigateToNote(noteId, Number.isFinite(line) ? line : undefined);
    }
  }, [notesLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  // Generalised content-change handler keyed by noteId — used by BOTH the main
  // editor and the split (reference) pane so each saves its own note.
  const handleContentChangeForNote = useCallback(
    (noteId: string, content: string) => {
      if (!noteId || !vaultPath) return;
      if (useStore.getState().readOnlyNoteIds.includes(noteId)) return;

      // An empty echo from an editor that mounted before the note's text was
      // loaded (large-file placeholder, load timeout) must never be persisted —
      // it would wipe the file. A genuinely emptied note always has a loaded
      // baseline in noteContent, so it still saves (P0-3).
      if (content === "" && !useStore.getState().noteContent.has(noteId)) return;

      // Mark the note dirty on a real change so unsavedNoteIds is reliable in
      // ALL editor modes. WYSIWYG marks itself via markdownUpdated, but Source
      // and Vim only call this handler — without this, an external/synced change
      // would overwrite their unsaved local edits (data loss). Conditioned on a
      // genuine diff so initial editor echoes don't spuriously mark notes dirty.
      if (useStore.getState().getNoteContent(noteId) !== content) {
        useStore.getState().markUnsaved(noteId);
      }

      setNoteContent(noteId, content);

      if (!autoSaveEnabled) return;

      const existing = saveTimers.current.get(noteId);
      if (existing) clearTimeout(existing);

      const timer = setTimeout(async () => {
        const state = useStore.getState();
        const note = state.notes.find((n) => n.id === noteId);
        if (!note) return;

        state.flushPendingContent();
        // Only the loaded in-memory copy is authoritative; "" is a valid save
        // (the user deleted everything). No entry = never loaded: don't write.
        const contentToSave = useStore.getState().noteContent.get(noteId);
        if (contentToSave === undefined) { saveTimers.current.delete(noteId); return; }

        const words = contentToSave.trim().split(/\s+/).filter(Boolean).length;
        updateNote(noteId, { wordCount: words });

        saveTimers.current.delete(noteId);
        try {
          await writeNote(vaultPath, note.path, contentToSave);
        } catch (err) {
          // Keep the note marked unsaved (so close/retry still saves it) and
          // tell the user — a silent failure here lost text on quit (P0-5).
          console.error(`Auto-save failed for ${note.path}:`, err);
          addToastRef.current?.(`Couldn't save "${note.title}": ${err instanceof Error ? err.message : String(err)}`, "error", 8000);
          return;
        }
        // Another vault opened during the write: this id is now a different note.
        if (useStore.getState().vaultPath !== vaultPath) return;
        const finalId = await maybeAutoRenameUntitledNote(vaultPath, noteId, contentToSave);
        if (useStore.getState().vaultPath !== vaultPath) return;
        useStore.getState().setNoteMetaFromContent(finalId, contentToSave);
        // Only clear the dirty flag if nothing new was typed during the write.
        const after = useStore.getState();
        after.flushPendingContent();
        const latestContent = useStore.getState().noteContent.get(finalId);
        if (latestContent === contentToSave) {
          markSaved(finalId);
          const savedNote = useStore.getState().notes.find((n) => n.id === finalId);
          if (savedNote) void triggerAutoTagWebhooks(vaultPath, savedNote, contentToSave);
        } else if (finalId !== noteId && latestContent !== undefined) {
          // User kept typing while the auto-rename was in flight: migrate any
          // timer queued under the old noteId to the renamed noteId.
          const staleTimer = saveTimers.current.get(noteId);
          if (staleTimer) {
            clearTimeout(staleTimer);
            saveTimers.current.delete(noteId);
          }
          if (!saveTimers.current.has(finalId)) {
            const followUp = setTimeout(async () => {
              saveTimers.current.delete(finalId);
              const st = useStore.getState();
              st.flushPendingContent();
              const nextContent = useStore.getState().noteContent.get(finalId);
              const curNote = useStore.getState().notes.find((n) => n.id === finalId);
              if (!curNote || nextContent === undefined || useStore.getState().vaultPath !== vaultPath) return;
              try {
                await writeNote(vaultPath, curNote.path, nextContent);
                if (useStore.getState().vaultPath !== vaultPath) return;
                useStore.getState().setNoteMetaFromContent(finalId, nextContent);
                useStore.getState().flushPendingContent();
                if (useStore.getState().noteContent.get(finalId) === nextContent) {
                  markSaved(finalId);
                  const savedNote = useStore.getState().notes.find((n) => n.id === finalId);
                  if (savedNote && useStore.getState().vaultPath === vaultPath) {
                    void triggerAutoTagWebhooks(vaultPath, savedNote, nextContent);
                  }
                }
              } catch (err) {
                console.error(`Auto-save failed for ${curNote.path}:`, err);
              }
            }, autoSaveInterval);
            saveTimers.current.set(finalId, followUp);
          }
        }
      }, autoSaveInterval);
      saveTimers.current.set(noteId, timer);
    },
    [vaultPath, updateNote, setNoteContent, markSaved, autoSaveEnabled, autoSaveInterval]
  );

  const handleContentChange = useCallback(
    (content: string) => { if (effectiveNoteId) handleContentChangeForNote(effectiveNoteId, content); },
    [effectiveNoteId, handleContentChangeForNote]
  );

  const splitContentChange = useCallback(
    (content: string) => { if (splitNoteId) handleContentChangeForNote(splitNoteId, content); },
    [splitNoteId, handleContentChangeForNote]
  );

  const forceSave = useCallback(async () => {
    if (!effectiveNoteId || !vaultPath) return;
    const existing = saveTimers.current.get(effectiveNoteId);
    if (existing) { clearTimeout(existing); saveTimers.current.delete(effectiveNoteId); }

    commitLiveEditorContent(effectiveNoteId);
    const state = useStore.getState();
    const note = state.notes.find((n) => n.id === effectiveNoteId);
    if (note) {
      if (isCustomViewerFile(note.path)) {
        return; // Dedicated viewers manage their own persistence
      }
      state.flushPendingContent();
      const content = useStore.getState().noteContent.get(effectiveNoteId);
      if (content === undefined) return; // not loaded — nothing to save
      const words = content.trim().split(/\s+/).filter(Boolean).length;
      updateNote(effectiveNoteId, { wordCount: words });
      try {
        await writeNote(vaultPath, note.path, content);
      } catch (err) {
        console.error(`Save failed for ${note.path}:`, err);
        addToastRef.current?.(`Couldn't save "${note.title}": ${err instanceof Error ? err.message : String(err)}`, "error", 8000);
        return;
      }
      if (useStore.getState().vaultPath !== vaultPath) return;
      const finalId = await maybeAutoRenameUntitledNote(vaultPath, effectiveNoteId, content);
      if (useStore.getState().vaultPath !== vaultPath) return;
      useStore.getState().setNoteMetaFromContent(finalId, content);
      useStore.getState().flushPendingContent();
      if (useStore.getState().noteContent.get(finalId) === content) {
        markSaved(finalId);
        const savedNote = useStore.getState().notes.find((n) => n.id === finalId);
        if (savedNote) void triggerAutoTagWebhooks(vaultPath, savedNote, content);
      }
    }
  }, [effectiveNoteId, vaultPath, updateNote, markSaved]);

  // Keyboard shortcuts — read bindings from store so hotkey rebinding works at runtime
  // Skip on mobile where desktop shortcuts don't apply
  useEffect(() => {
    if (getBridge().isMobile) return;
    const handler = async (e: KeyboardEvent) => {
      if (e.repeat) return;
      const isFnKey = /^F([1-9]|1[0-2])$/.test(e.key);
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !isFnKey) return;

      // Build the pressed combo string to match against store hotkeys
      const parts: string[] = [];
      if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
      if (e.shiftKey) parts.push("Shift");
      if (e.altKey) parts.push("Alt");
      const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      parts.push(key);
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && key === "N") {
        e.preventDefault();
        void invoke("window:new").catch(console.error);
        return;
      }
      const combo = parts.join("+");

      // Read current hotkey bindings from store
      const { hotkeys, pluginCommands } = useStore.getState();
      const match = hotkeys.find((h) => h.binding === combo);
      if (!match) {
        // Plugin command shortcuts (registerCommand's 4th argument) were only
        // shown in the palette, never bound (P1-6). Built-in hotkeys win.
        const norm = (b: string) => {
          const keys = b.split("+").map((k) => k.trim());
          const mods = new Set(keys.slice(0, -1).map((m) => (m === "Cmd" || m === "Meta" || m === "Mod" ? "Ctrl" : m)));
          const last = keys[keys.length - 1] ?? "";
          return [...["Ctrl", "Shift", "Alt"].filter((m) => mods.has(m)), last.length === 1 ? last.toUpperCase() : last].join("+");
        };
        const pc = pluginCommands.find((c) => c.shortcut && norm(c.shortcut) === norm(combo));
        if (pc) {
          e.preventDefault();
          try { pc.handler(); } catch (err) { console.error(`Plugin command ${pc.id} failed:`, err); }
        } else if (combo === "Ctrl+Shift+G") {
          // Normally a system-wide shortcut held by the main process, but it can't
          // be registered on Wayland or when another app already owns it.
          e.preventDefault();
          setQuickCaptureOpen(true);
        }
        return;
      }

      e.preventDefault();

      switch (match.id) {
        case "force-save": {
          await forceSave();
          break;
        }
        case "command-palette":
          setCommandPaletteOpen(true);
          break;
        case "daily-note":
          newDailyNote();
          break;
        case "toggle-sidebar":
          useStore.getState().setSidebarCollapsed(!useStore.getState().sidebarCollapsed);
          break;
        case "split-preview":
          useStore.getState().setShowPreview(!useStore.getState().showPreview);
          break;
        case "search":
          setVaultSearchOpen(true);
          break;
        case "new-note":
          newNote();
          break;
        case "close-note": {
          const tabId = useStore.getState().activeTabId;
          if (tabId) useStore.getState().closeTab(tabId);
          break;
        }
        case "graph-view":
          useStore.getState().setGraphViewOpen(!useStore.getState().graphViewOpen);
          break;
        case "grimoire-query":
          useStore.getState().setShowPreview(!useStore.getState().showPreview);
          break;
        case "quit-app":
          getCurrentWindow().close();
          break;
        case "ai-summarize":
        case "ai-expand":
        case "ai-rewrite": {
          const state = useStore.getState();
          if (!state.enableAIAssistant) break;
          if (match.id === "ai-summarize" && !state.aiToolSummarize) break;
          if (match.id === "ai-expand" && !state.aiToolExpand) break;
          if (match.id === "ai-rewrite" && !state.aiToolRewrite) break;
          const captured = captureActiveSelection();
          if (!captured) break;
          const note = state.notes.find((n) => n.id === (state.activeTabId ?? state.activeNoteId));
          const context: TemplateContext = {
            selection: captured.text,
            title: note?.title,
            filename: note?.path,
          };
          let promptTemplate: string;
          let actionName: string;
          if (match.id === "ai-summarize") {
            promptTemplate = "Summarize the following text concisely:\n\n{{selection}}";
            actionName = "Summarizing";
          } else if (match.id === "ai-expand") {
            promptTemplate = "Expand and elaborate on the following text while keeping the same style:\n\n{{selection}}";
            actionName = "Expanding";
          } else {
            promptTemplate = "Rewrite the following text to improve clarity and flow while preserving the meaning:\n\n{{selection}}";
            actionName = "Rewriting";
          }
          const guardedMessages = buildGuardedTemplateMessages(promptTemplate, context);
          const toastId = addToast(`${actionName}...`, "loading");
          (async () => {
            try {
              let result = "";
              for await (const chunk of streamChat(state.inlineAI, guardedMessages)) {
                result += chunk;
              }
              captured.replace(stripRemoteMarkdownImages(result));
              removeToast(toastId);
              addToast(`${actionName} complete`, "success", 2000);
            } catch (err) {
              console.error("AI keyboard shortcut error:", err);
              removeToast(toastId);
              addToast("AI operation failed", "error", 3000);
            }
          })();
          break;
        }
        case "ai-presets": {
          const state = useStore.getState();
          if (!state.enableAIAssistant) break;
          const captured = captureActiveSelection();
          if (!captured) break;
          const presets = state.aiPromptPresets;
          if (presets.length === 0) break;
          setAiPresetsSelection(captured);
          break;
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- newNote/newDailyNote are recreated per render; re-registering listener every render is wasteful
  }, [effectiveNoteId, vaultPath, markSaved, setCommandPaletteOpen, addToast, removeToast, forceSave]);

  const [aiPresetsSelection, setAiPresetsSelection] = useState<CapturedSelection | null>(null);
  const [pendingConflict, setPendingConflict] = useState<ConflictMergeTarget | null>(null);
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [voiceCaptureOpen, setVoiceCaptureOpen] = useState(false);
  const [voiceCaptureTargetId, setVoiceCaptureTargetId] = useState<string | null>(null);

  // Android Share-Sheet (ACTION_SEND): clip shared text/URLs into today's Daily Note
  useEffect(() => {
    if (!getBridge().isMobile || !vaultPath) return;
    let removeListener: (() => void) | null = null;
    let cancelled = false;

    const handleSharedText = async (payload: { text?: string; subject?: string }) => {
      const text = payload?.text?.trim();
      if (!text || cancelled) return;
      const st = useStore.getState();
      const vp = st.vaultPath;
      if (!vp) return;
      const today = localDateString();
      const dailyPath = `daily/${today}.md`;
      const existing = st.notes.find((n) => n.path === dailyPath || n.id === dailyPath);
      const heading = payload.subject?.trim() ? `### ${payload.subject.trim()}\n` : "";
      const clip = `\n${heading}${text}\n`;
      try {
        let base = existing ? (st.noteContent.get(existing.id) ?? existing.content) : `# ${today}\n`;
        if (existing && !base) {
          base = await readNote(vp, existing.path).catch(() => `# ${today}\n`);
        }
        const nextContent = base.trimEnd() + "\n" + clip;
        await writeNote(vp, dailyPath, nextContent);
        if (existing) {
          st.forceSetNoteContent(existing.id, nextContent);
          st.bumpExternalVersion(existing.id);
        } else {
          const now = Date.now();
          st.addNote({
            id: dailyPath,
            title: today,
            content: nextContent,
            path: dailyPath,
            tags: ["daily"],
            createdAt: now,
            updatedAt: now,
            wordCount: nextContent.trim().split(/\s+/).filter(Boolean).length,
          });
        }
        st.openNoteRespectingSetting(dailyPath);
        addToastRef.current?.(`Clipped to Daily Note (${today})`, "success", 3000);
      } catch (err) {
        console.warn("Failed to clip shared text:", err);
      }
    };

    void import("@capacitor/core").then(async ({ registerPlugin }) => {
      const ShareTarget = registerPlugin<{
        getPendingShare(): Promise<{ text?: string; subject?: string }>;
        addListener(
          event: "shareReceived",
          cb: (data: { text?: string; subject?: string }) => void,
        ): Promise<{ remove: () => Promise<void> }>;
      }>("ShareTarget");
      try {
        const pending = await ShareTarget.getPendingShare();
        if (pending?.text) await handleSharedText(pending);
        const handle = await ShareTarget.addListener("shareReceived", (data) => {
          void handleSharedText(data);
        });
        removeListener = () => { void handle.remove(); };
      } catch {
        // ShareTarget plugin unavailable (non-Android environment)
      }
    });

    return () => {
      cancelled = true;
      removeListener?.();
    };
  }, [vaultPath]);

  const [windowWidth, setWindowWidth] = useState(window.innerWidth);

  // ── Mobile platform detection ──
  const isMobile = getBridge().isMobile;
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [mobileBottomSheetOpen, setMobileBottomSheetOpen] = useState(false);

  // Topmost-overlay closer for the Android back button (read by onCloseRequested).
  // Ordered by visual stacking — close what's most "on top" first.
  closeTopOverlayRef.current = () => {
    if (showFolderPicker) { setShowFolderPicker(false); return true; }
    if (settingsOpen) { setSettingsOpen(false); return true; }
    if (commandPaletteOpen) { setCommandPaletteOpen(false); return true; }
    if (mobileBottomSheetOpen) { setMobileBottomSheetOpen(false); setRightSidebarTab(null); return true; }
    if (mobileDrawerOpen) { setMobileDrawerOpen(false); return true; }
    if (showVaultPicker && vaultPath) { setShowVaultPicker(false); return true; }
    return false;
  };

  const gripSyncEnabled = useStore((s) => s.gripSyncEnabled);
  const gripUrl = useStore((s) => s.gripUrl);
  const gripApiKey = useStore((s) => s.gripApiKey);

  // Set platform attribute on <html> for CSS
  useEffect(() => {
    document.documentElement.setAttribute("data-platform", isMobile ? "mobile" : "desktop");
  }, [isMobile]);

  // ── Grip WebSocket auto-sync ──
  // Works on both mobile and desktop — connects to the Grip server and
  // reloads the vault file list whenever a file push or sync is signalled.
  useEffect(() => {
    if (!gripSyncEnabled || !gripUrl || !vaultPath) return;
    const handle = connectGripSync(
      gripUrl,
      (event) => {
        // Accept both "file_pushed" (canonical) and "file_synced" (legacy alias)
        if (
          event.type === "file_pushed" ||
          event.type === "file_synced" ||
          event.type === "files_deleted" ||
          event.type === "sync_triggered"
        ) {
          const { showHiddenFolders, showHiddenFiles, detectAllExtensions: dae } = useStore.getState();
          loadVault(vaultPath, dae, showHiddenFolders, showHiddenFiles)
            .then(({ notes: loaded, folders }) => {
              const prevNotes = useStore.getState().notes;
              useStore.getState().setNotes(loaded);
              useStore.getState().setFolders(folders);
              // Synced files that are open in a tab must also refresh the
              // noteContent map + remount the editor — setNotes alone left
              // the editor on the stale doc, and the next keystroke saved
              // it over the synced version.
              void refreshExternallyChangedNotes(loaded, prevNotes);
            })
            .catch((err: unknown) => console.error("Grip sync vault reload failed:", err));
        }
      },
      (_status) => { /* status changes are informational; no UI surface yet */ },
      gripApiKey || undefined,
    );
    return () => handle.disconnect();
  }, [gripSyncEnabled, gripUrl, gripApiKey, vaultPath, refreshExternallyChangedNotes]);

  // "Create vault in iCloud Drive" (Settings → Cloud sync) opens the new vault
  // through the normal selectVault path.
  const selectVaultRef = useRef(selectVault);
  selectVaultRef.current = selectVault;
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ path: string; name: string }>).detail;
      if (d?.path) void selectVaultRef.current(d.path, d.name || d.path.split(/[\\/]/).pop() || d.path);
    };
    window.addEventListener("grimoire:open-vault", onOpen);
    return () => window.removeEventListener("grimoire:open-vault", onOpen);
  }, []);

  // iCloud Drive (macOS): with "Optimize Mac Storage" iCloud evicts files to
  // ".Name.md.icloud" placeholders that the vault can't read. Ask iCloud to
  // bring the vault's files back, then reload once they've had time to land.
  useEffect(() => {
    if (!vaultPath || isMobile) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    invoke<{ requested: boolean; evicted: number }>("icloud:download", { vault: vaultPath })
      .then((r) => {
        if (cancelled || !r?.requested) return;
        addToastRef.current?.(`Downloading ${r.evicted} file(s) from iCloud Drive…`, "info", 5000);
        timer = setTimeout(() => {
          const { showHiddenFolders, showHiddenFiles, detectAllExtensions: dae } = useStore.getState();
          loadVault(vaultPath, dae, showHiddenFolders, showHiddenFiles).then(({ notes: loaded, folders }) => {
            if (cancelled || useStore.getState().vaultPath !== vaultPath) return;
            const prevNotes = useStore.getState().notes;
            useStore.getState().setNotes(loaded);
            useStore.getState().setFolders(folders);
            void refreshExternallyChangedNotes(loaded, prevNotes);
          }).catch(() => { /* watcher will catch up */ });
        }, 15_000);
      })
      .catch(() => { /* not on macOS / older main process */ });
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [vaultPath, isMobile, refreshExternallyChangedNotes]);

  // ── Cloud sync (Google Drive / OneDrive) ──
  // Runs shortly after a vault opens, every N minutes, when the window regains
  // focus / the app resumes, and on demand ("grimoire:cloud-sync-now"). Files
  // the run changed on disk are reloaded through the same keep-both refresh
  // path as Grip/git/external edits, so an open note never saves stale text
  // over a synced version.
  const cloudSyncCfg = useStore((s) => (s.vaultPath ? s.cloudSyncByVault[s.vaultPath] : undefined));
  const cloudSyncIntervalMins = useStore((s) => s.cloudSyncIntervalMins);
  useEffect(() => {
    if (!vaultPath || !cloudSyncCfg) return;
    let disposed = false;
    let lastRun = 0;
    const run = async (opts: { allowMassDelete?: boolean; manual?: boolean } = {}) => {
      if (disposed) return;
      const st = useStore.getState();
      if (st.vaultPath !== vaultPath) return;
      lastRun = Date.now();
      commitLiveEditorContent(st.activeTabId ?? st.activeNoteId);
      commitLiveEditorContent(st.splitNoteId);
      st.flushPendingContent();
      const { runCloudSync, describeReport, getCloudSyncStatus, PROVIDER_LABEL } = await import("@/lib/cloudSync");
      const clientId = cloudSyncCfg.provider === "gdrive" ? st.cloudSyncGoogleClientId : st.cloudSyncOneDriveClientId;
      const report = await runCloudSync({
        vault: vaultPath,
        provider: cloudSyncCfg.provider,
        clientId,
        remoteFolder: cloudSyncCfg.remoteFolder,
        deviceId: st.deviceId,
        isDirty: (p) => useStore.getState().unsavedNoteIds.has(p),
        allowMassDelete: opts.allowMassDelete,
      });
      if (disposed) return;
      if (!report) {
        const err = getCloudSyncStatus().lastError;
        if (err && opts.manual) addToastRef.current?.(`${PROVIDER_LABEL[cloudSyncCfg.provider]}: ${err}`, "error", 8000);
        else if (err) console.warn("[cloud-sync]", err);
        return;
      }
      if (report.conflicts.length > 0) {
        addToastRef.current?.(
          `Sync conflict — kept both: ${report.conflicts.map((c) => c.conflictPath.split("/").pop()).join(", ")}`,
          "info",
          8000,
        );
      } else if (opts.manual) {
        addToastRef.current?.(`${PROVIDER_LABEL[cloudSyncCfg.provider]}: ${describeReport(report)}`, "info", 4000);
      }
      if (report.changedLocal.length > 0) {
        const { showHiddenFolders, showHiddenFiles, detectAllExtensions: dae } = useStore.getState();
        try {
          const { notes: loaded, folders } = await loadVault(vaultPath, dae, showHiddenFolders, showHiddenFiles);
          if (disposed || useStore.getState().vaultPath !== vaultPath) return;
          const prevNotes = useStore.getState().notes;
          useStore.getState().setNotes(loaded);
          useStore.getState().setFolders(folders);
          void refreshExternallyChangedNotes(loaded, prevNotes);
        } catch (err) {
          console.error("Cloud sync vault reload failed:", err);
        }
      }
    };
    const first = setTimeout(() => void run(), 3000);
    const mins = Math.max(1, cloudSyncIntervalMins || 0);
    const interval = cloudSyncIntervalMins > 0 ? setInterval(() => void run(), mins * 60_000) : null;
    const onFocus = () => {
      if (document.visibilityState === "visible" && Date.now() - lastRun > 60_000) void run();
    };
    const onNow = (e: Event) => {
      const detail = (e as CustomEvent<{ allowMassDelete?: boolean }>).detail ?? {};
      void run({ allowMassDelete: !!detail.allowMassDelete, manual: true });
    };
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("focus", onFocus);
    window.addEventListener("grimoire:cloud-sync-now", onNow);
    return () => {
      disposed = true;
      clearTimeout(first);
      if (interval) clearInterval(interval);
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("grimoire:cloud-sync-now", onNow);
    };
  }, [vaultPath, cloudSyncCfg, cloudSyncIntervalMins, refreshExternallyChangedNotes]);

  // Edge swipe to open drawer on mobile
  useEffect(() => {
    if (!isMobile) return;
    return onEdgeSwipe("right", () => setMobileDrawerOpen(true));
  }, [isMobile]);

  // Long-press anywhere → synthetic contextmenu event, so every existing
  // onContextMenu handler (sidebar rows, tabs, kanban) works on touch.
  useEffect(() => {
    if (!isMobile) return;
    return installLongPressContextMenu();
  }, [isMobile]);

  // On mobile, opening a right sidebar tab opens the bottom sheet instead.
  // Skip the initial mount: a persisted rightSidebarTab would otherwise pop
  // the sheet over the welcome screen at launch.
  const sheetMountedRef = useRef(false);
  useEffect(() => {
    if (!sheetMountedRef.current) {
      sheetMountedRef.current = true;
      return;
    }
    if (isMobile && rightSidebarTab) {
      queueMicrotask(() => setMobileBottomSheetOpen(true));
    }
  }, [isMobile, rightSidebarTab]);

  // Track window width for responsive layout
  useEffect(() => {
    const handleResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // REGRESSION-CRITICAL (fix c671a640): in windowed mode the browser's native
  // PageDown/PageUp shifts the viewport HORIZONTALLY. This capture-phase handler
  // takes over paging on the nearest scrollable ancestor instead, and must be
  // paired with `overflow-x: clip` in index.css. Removing either reintroduces the
  // horizontal-shift regression. Do not delete without replacing both halves.
  useEffect(() => {
    const handlePageKey = (e: KeyboardEvent) => {
      if (e.key !== "PageDown" && e.key !== "PageUp") return;
      if ((e.target as HTMLElement)?.closest?.(".cm-editor")) return;
      const delta = e.key === "PageDown" ? 1 : -1;

      let scroller: HTMLElement | null = null;
      let el: HTMLElement | null = e.target instanceof HTMLElement ? e.target : document.body;
      while (el) {
        const s = getComputedStyle(el);
        if ((s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 1) {
          scroller = el;
          break;
        }
        el = el.parentElement;
      }

      // Walk-up from body/html fails in reading mode (both have overflow:hidden).
      // Fall back to finding the known scrollable container directly.
      if (!scroller) {
        const candidate = document.querySelector(".grimoire-reader-mode, .milkdown .ProseMirror[contenteditable='true']");
        if (candidate instanceof HTMLElement && candidate.scrollHeight > candidate.clientHeight + 1) {
          scroller = candidate;
        }
      }

      if (scroller) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.shiftKey) {
          const view = getActiveEditorView();
          if (view) {
            const { anchor } = view.state.selection;
            const scrollAmount = scroller.clientHeight * 0.85;
            scroller.scrollTop += delta * scrollAmount;
            requestAnimationFrame(() => {
              const caretPos = delta > 0 ? scroller.scrollTop + scroller.clientHeight : scroller.scrollTop;
              const pos = view.posAtCoords({ left: scroller.getBoundingClientRect().left + scroller.clientWidth / 2, top: caretPos });
              if (pos) {
                view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, pos.pos)));
              }
            });
          } else {
            scroller.scrollTop += delta * scroller.clientHeight * 0.85;
          }
        } else {
          scroller.scrollTop += delta * scroller.clientHeight * 0.85;
        }
      }
    };
    window.addEventListener("keydown", handlePageKey, true);
    return () => window.removeEventListener("keydown", handlePageKey, true);
  }, []);

  // Auto-collapse sidebars on narrow windows
  useEffect(() => {
    if (windowWidth < 700 && !sidebarCollapsed) {
      setSidebarCollapsed(true);
    }
  }, [windowWidth]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {vaultSearchOpen && <ErrorBoundary fallback={<div style={{ position: "fixed", top: 28, right: 0, width: 380, maxHeight: "calc(100vh - 52px)", background: "var(--surface)", borderLeft: "1px solid var(--overlay)", borderBottom: "1px solid var(--overlay)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", zIndex: 100, boxShadow: "0 4px 24px rgba(0,0,0,0.3)", padding: 20, textAlign: "center" as const }}><p style={{ color: "var(--red)", fontSize: 13, fontWeight: 600 }}>Search encountered an error</p><p style={{ color: "var(--muted)", fontSize: 11, marginTop: 8 }}>Try closing and reopening vault search (Ctrl+Shift+F)</p><button onClick={() => setVaultSearchOpen(false)} style={{ marginTop: 12, background: "var(--overlay)", color: "var(--text)", border: "1px solid var(--overlay)", borderRadius: 4, padding: "4px 12px", cursor: "pointer", fontSize: 11 }}>Close</button></div>}><VaultSearch onClose={() => setVaultSearchOpen(false)} /></ErrorBoundary>}
      {!isMobile && <SpellcheckContextMenu />}
      {commandPaletteOpen && (
        <CommandPalette
          onNewNote={newNote}
          onNewDailyNote={newDailyNote}
          onExportPdf={exportPdf}
          onExportHtml={exportHtml}
          onExportMarkdown={exportMarkdown}
          onRandomNote={openRandomNote}
          onNewNoteFromTemplate={newNoteFromTemplate}
          onInsertTemplate={insertTemplate}
          onTranscribeAudio={transcribeAudioToNote}
          onConsolidateVault={consolidateVaultByTag}
          onAnalyzeNote={analyzeActiveNote}
          onForceSave={forceSave}
          onFileRecovery={() => setFileRecoveryOpen(true)}
          onQuickCapture={() => setQuickCaptureOpen(true)}
          onNewCanvas={createNewCanvas}
          onNewHtmlVisual={createNewHtmlVisual}
          onNewWindow={!isMobile ? () => { void invoke("window:new").catch(console.error); } : undefined}
        />
      )}
      {settingsOpen && <ErrorBoundary><React.Suspense fallback={null}><SettingsModal initialCategory={settingsInitialCategory} /></React.Suspense></ErrorBoundary>}
      {conflictCleanupOpen && <React.Suspense fallback={null}><ConflictCleanup onClose={() => setConflictCleanupOpen(false)} /></React.Suspense>}
      <PrivacyGlassesStyles />
      <LinkPreview />
      <AppDialogHost />
      <FolderPickerHost />
      <VersionHistoryHost />
      <TemplatePickerHost />
      {showPdfDialog && activeNote && (
        <React.Suspense fallback={null}>
          <PdfExportDialog
            noteTitle={activeNote.title}
            onExport={handlePdfExport}
            onClose={() => setShowPdfDialog(false)}
          />
        </React.Suspense>
      )}

      <div
        style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}
        data-privacy-blur-sidebar={privacyGlassesEnabled && privacyBlurSidebar ? "true" : "false"}
      >
      {/* Desktop: TitleBar; Mobile: system status bar via CSS safe-area */}
      {!isMobile && <TitleBar />}
      <PluginTrustBanner />

      {/* Mobile drawer for sidebar */}
      {isMobile && (
        <MobileDrawer
          open={mobileDrawerOpen}
          onClose={() => setMobileDrawerOpen(false)}
          vaultName={vaultName}
          onSwitchVault={() => { setMobileDrawerOpen(false); openVault(); }}
        >
          <Sidebar
            onNewNote={() => { newNote(); setMobileDrawerOpen(false); }}
            onOpenVault={openVault}
            onOpenInNewWindow={openNoteInNewWindow}
          />
        </MobileDrawer>
      )}

      {/* Mobile folder browser for picking a vault on shared storage */}
      {isMobile && showFolderPicker && (
        <MobileFolderPicker
          onSelect={(path, name) => {
            setShowFolderPicker(false);
            setShowVaultPicker(false);
            selectVault(path, name);
          }}
          onCancel={() => setShowFolderPicker(false)}
        />
      )}

      {/* Mobile bottom sheet for right sidebar panels */}
      {isMobile && (
        <MobileBottomSheet
          open={mobileBottomSheetOpen}
          onClose={() => { setMobileBottomSheetOpen(false); setRightSidebarTab(null); }}
          title={rightSidebarTab ? rightSidebarTab.charAt(0).toUpperCase() + rightSidebarTab.slice(1) : undefined}
        >
          <RightSidebar activeNote={activeNote ?? null} />
        </MobileBottomSheet>
      )}

      <div style={{ display: "flex", flex: 1, overflow: "hidden", overflowX: "clip" }}>
        {/* Desktop: LeftRibbon + Sidebar inline */}
        {!isMobile && (
          <>
            <LeftRibbon
              onOpenSettings={() => setSettingsOpen(true)}
              onRandomNote={openRandomNote}
            />
            <Sidebar
              onNewNote={newNote}
              onOpenVault={openVault}
              onOpenInNewWindow={openNoteInNewWindow}
            />
            {!sidebarCollapsed && (
              <ResizeHandle
                side="left"
                onResize={(delta) => {
                  const maxW = Math.min(480, windowWidth * 0.4);
                  const cur = useStore.getState().sidebarWidth;
                  setSidebarWidth(Math.max(160, Math.min(maxW, cur + delta)));
                }}
              />
            )}
          </>
        )}

        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", overflowX: "clip", minWidth: 0 }}>
          {/* Tab bar */}
          {vaultPath && !showVaultPicker && <TabBar onNewNote={newNote} />}

          {/* Title bar */}
          {activeNote && !showVaultPicker && (
            <div style={titleBarStyle} className="grimoire-note-title-bar">
              <span style={{ fontSize: 13, color: "var(--subtext)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {activeNote.title}
              </span>
              {unsavedNoteIds.has(activeNote.id) && (
                <span style={{ fontSize: 10, color: "var(--yellow)", marginLeft: 8 }}>●</span>
              )}
              {readOnlyNoteIds.includes(activeNote.id) && (
                <span
                  className="grimoire-read-only-indicator"
                  style={{ marginLeft: 8, fontSize: 10, color: "var(--peach)", background: "rgba(250,179,135,0.1)", padding: "2px 8px", borderRadius: 4, display: "flex", alignItems: "center", gap: 3, cursor: "pointer" }}
                  onClick={() => toggleReadOnly(activeNote.id)}
                  title="Click to unlock"
                >
                  LOCKED
                </span>
              )}
              <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 4 }}>
                {/* Privacy Glasses toggle */}
                <button
                  type="button"
                  onClick={() => setPrivacyGlassesEnabled(!privacyGlassesEnabled)}
                  title={privacyGlassesEnabled ? "Disable Privacy Glasses" : "Enable Privacy Glasses"}
                  style={{
                    fontSize: 10, padding: "2px 8px", borderRadius: 4, cursor: "pointer",
                    border: "none",
                    background: privacyGlassesEnabled ? "rgba(166,227,161,0.15)" : "transparent",
                    color: privacyGlassesEnabled ? "var(--green)" : "var(--muted)",
                    display: "flex", alignItems: "center", gap: 3,
                  }}
                >
                  {privacyGlassesEnabled ? "PRIVATE" : "OPEN"}
                </button>
                {!isCustomViewerFile(activeNote.path) && (
                  <ViewModeSelector
                    editorMode={editorMode}
                    setEditorMode={setEditorMode}
                    isReadOnly={readOnlyNoteIds.includes(activeNote.id)}
                    onToggleReadOnly={() => toggleReadOnly(activeNote.id)}
                  />
                )}
                {/* Mobile: FindBar has no Ctrl+F — give it a touch trigger; shown on markdown notes */}
                {isMobile && !vimMode && !isCustomViewerFile(activeNote.path) && (
                  <button
                    type="button"
                    onClick={() => window.dispatchEvent(new CustomEvent("grimoire:open-findbar"))}
                    title="Find in note"
                    aria-label="Find in note"
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "center",
                      minWidth: 32, minHeight: 32, borderRadius: 4, cursor: "pointer",
                      border: "none", background: "transparent", color: "var(--muted)",
                    }}
                  >
                    <SearchIcon size={15} />
                  </button>
                )}
                {/* Mobile: open the right-side panels (Outline/Backlinks/AI/…) as a
                    bottom sheet. On desktop these live in the LeftRibbon; on mobile
                    that ribbon is hidden, so this is the discoverable entry point. */}
                {isMobile && (
                  <button
                    type="button"
                    onClick={() => {
                      if (mobileBottomSheetOpen) {
                        setMobileBottomSheetOpen(false);
                      } else {
                        if (!rightSidebarTab) setRightSidebarTab("outline");
                        setMobileBottomSheetOpen(true);
                      }
                    }}
                    title="Panels"
                    aria-label="Open panels"
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "center",
                      minWidth: 32, minHeight: 32, borderRadius: 4, cursor: "pointer",
                      border: "none", background: mobileBottomSheetOpen ? "var(--overlay)" : "transparent",
                      color: mobileBottomSheetOpen ? "var(--lavender)" : "var(--muted)",
                    }}
                  >
                    <PanelRight size={15} />
                  </button>
                )}
                {/* Three-dot kebab menu */}
                <NoteActionsMenu note={activeNote} />
              </div>
            </div>
          )}

          {(!vaultPath || showVaultPicker) ? (
            <WelcomeScreen onOpenVault={openVault} onNewVault={createNewVault} onSelectVault={selectVault} onSwitchVault={vaultPath ? () => setShowVaultPicker(false) : undefined} onBrowseFolder={isMobile ? () => setShowFolderPicker(true) : undefined} />
          ) : vaultLoading ? (
            <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 8, color: "var(--muted)", fontSize: 13 }}>
              <div style={{ width: 20, height: 20, border: "2px solid var(--overlay)", borderTopColor: "var(--accent)", borderRadius: "50%", animation: "spin 0.8s linear infinite" }} />
              Loading vault...
            </div>
          ) : !activeNote ? (
            <HomeDashboard onNewNote={newNote} onNewDailyNote={newDailyNote} onRandomNote={openRandomNote} />
          ) : !noteContentReady && (
            isCustomViewerFile(activeNote.path) ||
            editorMode === "source" ||
            !isMarkdownFile(activeNote.path) ||
            (vimMode && editorMode !== "read" && !readOnlyNoteIds.includes(activeNote.id))
          ) ? (
            <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 13 }}>
              <div style={{ width: 16, height: 16, border: "2px solid var(--overlay)", borderTopColor: "var(--accent)", borderRadius: "50%", animation: "spin 0.8s linear infinite", marginRight: 8 }} />
              Loading note...
            </div>
          ) : (
            <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", overflowX: "clip" }}>
              {/* Back/Forward navigation + Frontmatter toggle */}
              <div style={{ display: "flex", alignItems: "center", gap: 2, padding: "2px 12px", borderBottom: "1px solid var(--overlay)" }}>
                <button
                  type="button"
                  onClick={navigateBack}
                  disabled={navigationIndex <= 0}
                  title="Go back"
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 22, height: 22, borderRadius: 4, cursor: navigationIndex > 0 ? "pointer" : "default",
                    border: "none", padding: 0, background: "transparent",
                    color: navigationIndex > 0 ? "var(--subtext)" : "var(--overlay)",
                    transition: "color 0.1s",
                  }}
                >
                  <ArrowLeft size={13} />
                </button>
                <button
                  type="button"
                  onClick={navigateForward}
                  disabled={navigationIndex >= navigationHistory.length - 1}
                  title="Go forward"
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 22, height: 22, borderRadius: 4, cursor: navigationIndex < navigationHistory.length - 1 ? "pointer" : "default",
                    border: "none", padding: 0, background: "transparent",
                    color: navigationIndex < navigationHistory.length - 1 ? "var(--subtext)" : "var(--overlay)",
                    transition: "color 0.1s",
                  }}
                >
                  <ArrowRight size={13} />
                </button>
                {isMarkdownFile(activeNote.path) && (
                  <button
                    type="button"
                    onClick={() => useStore.getState().setShowFrontmatter(!showFrontmatter)}
                    title={showFrontmatter ? "Hide frontmatter" : "Show frontmatter"}
                    style={{
                      display: "flex", alignItems: "center", gap: 3, marginLeft: 4,
                      fontSize: 10, color: "var(--muted)", cursor: "pointer",
                      border: "none", padding: "2px 6px", borderRadius: 4,
                      background: showFrontmatter ? "rgba(180,190,254,0.1)" : "transparent",
                      transition: "background 0.1s",
                    }}
                  >
                    <span style={{ transform: showFrontmatter ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 0.15s", display: "inline-flex" }}>&#9654;</span>
                    Frontmatter
                  </button>
                )}
              </div>
              {showFrontmatter && isMarkdownFile(activeNote.path) && (
                <FrontmatterEditor
                  content={activeNoteContent}
                  onChange={handleContentChange}
                  readOnly={readOnlyNoteIds.includes(activeNote.id) || editorMode === "read"}
                />
              )}
              <div style={{ flex: 1, overflow: "hidden", overflowX: "clip", position: "relative" }}>
                {activeNote.path.toLowerCase().endsWith(".excalidraw") ? (
                  <ErrorBoundary key={`eb-excalidraw-${activeNote.id}`}>
                    <React.Suspense fallback={
                      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 13 }}>
                        Loading Excalidraw...
                      </div>
                    }>
                      <ExcalidrawView key={activeNote.id} noteId={activeNote.id} />
                    </React.Suspense>
                  </ErrorBoundary>
                ) : activeNote.path.toLowerCase().endsWith(".canvas") ? (
                  <ErrorBoundary key={`eb-canvas-${activeNote.id}`}>
                    <React.Suspense fallback={
                      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 13 }}>
                        Loading Canvas...
                      </div>
                    }>
                      <CanvasView key={activeNote.id} noteId={activeNote.id} />
                    </React.Suspense>
                  </ErrorBoundary>
                ) : activeNote.path.toLowerCase().endsWith(".pdf") ? (
                  <ErrorBoundary key={`eb-pdf-${activeNote.id}`}>
                    <React.Suspense fallback={
                      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 13 }}>
                        Loading PDF...
                      </div>
                    }>
                      <PdfViewer key={activeNote.id} noteId={activeNote.id} />
                    </React.Suspense>
                  </ErrorBoundary>
                ) : isHtmlFile(activeNote.path) ? (
                  <ErrorBoundary key={`eb-html-${activeNote.id}`}>
                    <React.Suspense fallback={
                      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 13 }}>
                        Loading HTML visual...
                      </div>
                    }>
                      <HtmlViewer key={activeNote.id} noteId={activeNote.id} />
                    </React.Suspense>
                  </ErrorBoundary>
                ) : isImageFile(activeNote.path) ? (
                  <ErrorBoundary key={`eb-img-${activeNote.id}`}>
                    <React.Suspense fallback={
                      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 13 }}>
                        Loading image...
                      </div>
                    }>
                      <ImageViewer key={activeNote.id} noteId={activeNote.id} />
                    </React.Suspense>
                  </ErrorBoundary>
                ) : (
                  <FileDrop
                    noteId={activeNote.id}
                    readOnly={readOnlyNoteIds.includes(activeNote.id) || editorMode === "read" || !noteContentReady}
                    onInsert={(markdown) => {
                      if (!noteContentReady || !useStore.getState().loadedNoteIds.has(activeNote.id)) return;
                      commitLiveEditorContent(activeNote.id);
                      const cur = useStore.getState().noteContent.get(activeNote.id) ?? activeNoteContent;
                      const newContent = cur.trimEnd() + "\n\n" + markdown;
                      useStore.getState().forceSetNoteContent(activeNote.id, newContent);
                      useStore.getState().bumpExternalVersion(activeNote.id);
                      handleContentChange(newContent);
                    }}
                  >
                    <GrimoireEditor
                      key={String(vimMode) + ":" + String(editorMode === "source")}
                      noteId={activeNote.id}
                      content={activeNoteContent}
                      externalVersion={externalVersions[activeNote.id] ?? 0}
                      contentReady={noteContentReady}
                      onChange={handleContentChange}
                    />
                  </FileDrop>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Reference (split) pane — read-only view of another note beside the editor */}
        {!isMobile && splitNoteId && (
          <>
            <ResizeHandle
              side="right"
              onResize={(delta) => {
                const maxW = Math.min(windowWidth * 0.55, 900);
                setSplitWidth((cur) => Math.max(280, Math.min(maxW, cur + delta)));
              }}
            />
            <div style={{ width: splitWidth, flexShrink: 0, display: "flex", overflow: "hidden" }}>
              <ReferencePane
                noteId={splitNoteId}
                content={getNoteContent(splitNoteId)}
                contentReady={splitNoteContentReady}
                editorKey={splitNoteId + ":" + (externalVersions[splitNoteId] ?? 0)}
                onChange={splitContentChange}
              />
            </div>
          </>
        )}

        {/* Desktop: inline right sidebar with resize handle */}
        {!isMobile && rightSidebarTab && (
          <ResizeHandle
            side="right"
            onResize={(delta) => {
              const maxW = Math.min(500, windowWidth * 0.4);
              const cur = useStore.getState().rightSidebarWidth;
              setRightSidebarWidth(Math.max(200, Math.min(maxW, cur + delta)));
            }}
          />
        )}
        {!isMobile && <RightSidebar activeNote={activeNote ?? null} />}

        {/* Plugin view panel */}
        {activePluginViewId && (() => {
          const view = pluginViews.find((v) => v.id === activePluginViewId);
          if (!view) return null;
          return (
            <div style={pluginPanelStyle}>
              <div style={{ display: "flex", alignItems: "center", padding: "8px 12px", borderBottom: "1px solid var(--overlay)" }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: "var(--text)" }}>{view.title}</span>
                <button
                  style={{ marginLeft: "auto", color: "var(--muted)", cursor: "pointer", display: "flex" }}
                  onClick={() => setActivePluginViewId(null)}
                  title="Close plugin panel"
                >
                  ×
                </button>
              </div>
              <div style={{ flex: 1, overflowY: "auto", overflowX: "clip" }}>
                {view.render()}
              </div>
            </div>
          );
        })()}
      </div>

      {/* Bottom bar: MobileNavBar on mobile, status bar on desktop */}
      {isMobile ? (
        <>
          {vaultPath && !showVaultPicker && (
            <MobileFab
              onNewNote={newNote}
              onNewDailyNote={newDailyNote}
              onCommandPalette={() => setCommandPaletteOpen(true)}
            />
          )}
          <MobileNavBar
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenDrawer={() => setMobileDrawerOpen(true)}
            onOpenSearch={() => setVaultSearchOpen(true)}
          />
        </>
      ) : (
        <div style={statusBarStyle} className="grimoire-status-bar">
          <span
            style={{ fontSize: 11, color: "var(--subtext0)", cursor: "pointer" }}
            onClick={openVault}
            title="Switch vault"
          >
            {vaultPath ? (vaultPath.split(/[/\\]/).pop() || "Vault") : "No vault"}
          </span>
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 12 }}>
            {activeNote && (
              <>
                <span style={{ fontSize: 11, color: "var(--muted)" }}>
                  {activeNoteContent.trim() ? activeNoteContent.trim().split(/\s+/).length : 0} words
                </span>
                <span style={{ fontSize: 11, color: "var(--muted)" }}>
                  {activeNoteContent.length} chars
                </span>
              </>
            )}
            {pluginStatusItems.map((item) => (
              <React.Fragment key={item.id}>{item.render()}</React.Fragment>
            ))}
            <div style={{ display: "flex", alignItems: "center", gap: 8, borderLeft: "1px solid var(--overlay)", paddingLeft: 8, marginLeft: 4 }}>
              <StatusIndicators />
            </div>
          </div>
        </div>
      )}

      </div>

      {graphViewOpen && <ErrorBoundary><React.Suspense fallback={null}><GraphView /></React.Suspense></ErrorBoundary>}
      {kanbanViewOpen && <ErrorBoundary><React.Suspense fallback={null}><KanbanView /></React.Suspense></ErrorBoundary>}

      {aiPresetsSelection && (
        <AIPresetsPickerModal
          presets={useStore.getState().aiPromptPresets}
          onClose={() => setAiPresetsSelection(null)}
          onSelect={(preset) => {
            const captured = aiPresetsSelection;
            setAiPresetsSelection(null);
            const state = useStore.getState();
            const note = state.notes.find((n) => n.id === (state.activeTabId ?? state.activeNoteId));
            const guardedMessages = buildGuardedTemplateMessages(preset.prompt, {
              selection: captured.text,
              title: note?.title,
              filename: note?.path,
            });
            const toastId = addToast(`Running ${preset.name}...`, "loading");
            (async () => {
              try {
                let result = "";
                for await (const chunk of streamChat(state.inlineAI, guardedMessages)) {
                  result += chunk;
                }
                captured.replace(stripRemoteMarkdownImages(result));
                removeToast(toastId);
                addToast(`${preset.name} complete`, "success", 2000);
              } catch (err) {
                console.error("AI preset error:", err);
                removeToast(toastId);
                addToast("AI preset failed", "error", 3000);
              }
            })();
          }}
        />
      )}

      {pendingConflict && !conflictModalOpen && (
        <div
          style={{
            position: "fixed",
            bottom: 36,
            right: 16,
            zIndex: 1100,
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "8px 12px",
            borderRadius: 8,
            background: "var(--surface)",
            border: "1px solid var(--peach)",
            boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
            fontSize: 12,
            color: "var(--text)",
          }}
        >
          <span>Sync conflict in <strong>{pendingConflict.notePath}</strong></span>
          <button
            onClick={() => setConflictModalOpen(true)}
            style={{
              padding: "3px 10px",
              borderRadius: 5,
              border: "none",
              background: "var(--peach)",
              color: "var(--bg)",
              fontWeight: 600,
              fontSize: 11,
              cursor: "pointer",
            }}
          >
            Review &amp; Merge
          </button>
          <button
            onClick={() => setPendingConflict(null)}
            style={{
              background: "none",
              border: "none",
              color: "var(--muted)",
              cursor: "pointer",
              fontSize: 11,
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {pendingConflict && conflictModalOpen && (
        <ConflictMergeModal
          conflict={pendingConflict}
          onClose={() => setConflictModalOpen(false)}
          onResolve={async (choice) => {
            const target = pendingConflict;
            setConflictModalOpen(false);
            setPendingConflict(null);
            const vp = useStore.getState().vaultPath;
            if (!vp) return;
            try {
              const writeResolved = async (resolvedContent: string) => {
                if (isHtmlFile(target.notePath)) {
                  cancelHtmlViewerTimers(vp, target.notePath);
                  bumpHtmlWriteEpoch(vp, target.notePath);
                  await enqueueHtmlWrite(vp, target.notePath, async () => {
                    await writeNote(vp, target.notePath, resolvedContent);
                    setHtmlBaseline(vp, target.notePath, resolvedContent);
                  });
                } else {
                  await writeNote(vp, target.notePath, resolvedContent);
                }
              };
              if (choice === "mine") {
                const curSt = useStore.getState();
                const existingNote = curSt.notes.find((n) => n.id === target.noteId);
                const liveMine = existingNote
                  ? await getLiveNoteContent(vp, existingNote).catch(() => target.localContent)
                  : target.localContent;
                await writeResolved(liveMine);
                useStore.getState().forceSetNoteContent(target.noteId, liveMine);
                useStore.getState().markSaved(target.noteId);
              } else if (choice === "theirs") {
                await writeResolved(target.remoteContent);
                useStore.getState().forceSetNoteContent(target.noteId, target.remoteContent);
                useStore.getState().markSaved(target.noteId);
                useStore.getState().bumpExternalVersion(target.noteId);
              } else if (choice === "both") {
                const merged = `${target.localContent.trimEnd()}\n\n---\n\n${target.remoteContent.trimStart()}`;
                await writeResolved(merged);
                useStore.getState().forceSetNoteContent(target.noteId, merged);
                useStore.getState().markSaved(target.noteId);
                useStore.getState().bumpExternalVersion(target.noteId);
              }
              await invoke("delete_file", { vault: vp, path: target.conflictPath }).catch(() => { /* best-effort */ });
              useStore.getState().deleteNote(target.conflictPath);
              addToast("Conflict resolved", "success", 2500);
            } catch (err) {
              console.error("Failed to resolve conflict:", err);
              addToast("Failed to resolve conflict", "error", 3500);
            }
          }}
        />
      )}
      {voiceCaptureOpen && (
        <VoiceCaptureModal
          onClose={() => { setVoiceCaptureOpen(false); setVoiceCaptureTargetId(null); }}
          onCaptured={async (base64, name) => {
            const state = useStore.getState();
            const targetId = voiceCaptureTargetId ?? state.activeTabId ?? state.activeNoteId;
            const text = await transcribeAudio(state.transcribeAI, base64, name);
            if (!text.trim()) {
              addToast("Transcription returned no text.", "info");
              return;
            }
            const body = text.trim().replace(/\n/g, "\n> ");
            const callout = `\n> [!quote] Transcript — ${name}\n> ${body}\n`;
            const after = useStore.getState();
            const canWrite = Boolean(
              targetId &&
              after.notes.some((n) => n.id === targetId) &&
              !after.readOnlyNoteIds.includes(targetId) &&
              after.editorMode !== "read"
            );
            const inserted = canWrite && targetId
              ? await insertMarkdownAtCursor(callout, null, targetId, { allowLiveSelection: true })
              : false;
            if (!inserted) {
              navigator.clipboard.writeText(callout).catch(() => { /* ignore */ });
              throw new Error("Could not insert transcript into the target note (copied to clipboard).");
            }
            addToast("Transcript inserted.", "success", 2500);
          }}
        />
      )}
      {fileRecoveryOpen && (
        <ErrorBoundary>
          <React.Suspense fallback={null}>
            <FileRecoveryModal
              open={fileRecoveryOpen}
              onClose={() => setFileRecoveryOpen(false)}
              onRestoredNote={(relPath, restoredContent) => {
                const st = useStore.getState();
                const target = st.notes.find((n) => n.path === relPath);
                if (target) {
                  const existingTimer = saveTimers.current.get(target.id);
                  if (existingTimer) {
                    clearTimeout(existingTimer);
                    saveTimers.current.delete(target.id);
                  }
                  st.forceSetNoteContent(target.id, restoredContent);
                  st.setNoteMetaFromContent(target.id, restoredContent);
                  st.markSaved(target.id);
                  st.bumpExternalVersion(target.id);
                }
                addToast(`Restored snapshot for ${relPath}`, "success", 2500);
              }}
              onRestoredTrash={(restoredPath) => {
                const st = useStore.getState();
                const capturedVp = st.vaultPath;
                if (capturedVp) {
                  void loadVault(capturedVp, st.detectAllExtensions, st.showHiddenFolders, st.showHiddenFiles)
                    .then((loaded) => {
                      if (useStore.getState().vaultPath !== capturedVp) return;
                      useStore.getState().setNotes(loaded.notes);
                      useStore.getState().setFolders(loaded.folders);
                    })
                    .catch(() => { /* best-effort */ });
                }
                addToast(`Restored ${restoredPath} from Trash`, "success", 2500);
              }}
            />
          </React.Suspense>
        </ErrorBoundary>
      )}
      {quickCaptureOpen && (
        <ErrorBoundary>
          <React.Suspense fallback={null}>
            <QuickCaptureModal
              open={quickCaptureOpen}
              onClose={() => setQuickCaptureOpen(false)}
              onCaptured={(relPath) => {
                addToast(`Captured to ${relPath}`, "success", 2500);
              }}
            />
          </React.Suspense>
        </ErrorBoundary>
      )}
    </>
  );
}

const titleBarStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", padding: "6px 16px",
  borderBottom: "1px solid var(--overlay)", background: "var(--surface)",
  flexShrink: 0, minHeight: 34,
};

const pluginPanelStyle: React.CSSProperties = {
  display: "flex", flexDirection: "column", width: 240, flexShrink: 0,
  background: "var(--surface)", borderLeft: "1px solid var(--overlay)", height: "100%",
};

const statusBarStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", height: 24, flexShrink: 0,
  background: "var(--mantle)", borderTop: "1px solid var(--overlay)",
  padding: "0 12px", gap: 8,
};

export default App;
