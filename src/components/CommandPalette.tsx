import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Search, FileText, Plus, Calendar, Settings, Eye, EyeOff, Columns, Download, GitFork, ExternalLink, Star, Shuffle, BookOpen, Sparkles, List, CheckSquare, Kanban, GitBranch, Trash2, Mic, Send, Plug, FolderInput } from "lucide-react";
import { useStore, Note } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { invoke, getBridge } from "@/lib/bridge";
import { sendNoteToOutboundTarget } from "@/lib/connectors/outboundDispatch";
import { incomingInboxLock } from "@/lib/connectors/connectorRuntime";

interface Command {
  id: string;
  label: string;
  icon: React.ReactNode;
  shortcut?: string;
  action: () => void;
}

interface CommandPaletteProps {
  onNewNote: () => void;
  onNewDailyNote: () => void;
  onExportPdf: () => void;
  onExportHtml: () => void;
  onExportMarkdown: () => void;
  onRandomNote: () => void;
  onNewNoteFromTemplate: (key: string) => void;
  onInsertTemplate?: () => void;
  onTranscribeAudio?: () => void;
  onConsolidateVault?: () => void;
  onAnalyzeNote?: () => void;
  onForceSave?: () => void;
  onFileRecovery?: () => void;
  onQuickCapture?: () => void;
  onNewCanvas?: () => void;
  onNewHtmlVisual?: () => void;
  onNewWindow?: () => void;
}

export default function CommandPalette({ onNewNote, onNewDailyNote, onExportPdf, onExportHtml, onExportMarkdown, onRandomNote, onNewNoteFromTemplate, onInsertTemplate, onTranscribeAudio, onConsolidateVault, onAnalyzeNote, onForceSave, onFileRecovery, onQuickCapture, onNewCanvas, onNewHtmlVisual, onNewWindow }: CommandPaletteProps) {
  const {
    notes,
    vaultPath,
    openNoteRespectingSetting,
    setCommandPaletteOpen,
    setSettingsOpen,
    setConflictCleanupOpen,
    showPreview,
    setShowPreview,
    sidebarCollapsed,
    setSidebarCollapsed,
    pluginCommands,
    linkAutocompleteEnabled,
    setLinkAutocompleteEnabled,
    calloutsEnabled,
    setCalloutsEnabled,
    setGraphViewOpen,
    setKanbanViewOpen,
    rightSidebarTab,
    setRightSidebarTab,
    activeNoteId,
    toggleStar,
    starredNoteIds,
    vimMode,
    setVimMode,
    privacyGlassesEnabled,
    setPrivacyGlassesEnabled,
    setEditorMode,
    outboundWebhooks,
    incomingInboxFolder,
    incomingInboxTargetFolder,
  } = useStore(useShallow((s) => ({
    notes: s.notes,
    vaultPath: s.vaultPath,
    openNoteRespectingSetting: s.openNoteRespectingSetting,
    setCommandPaletteOpen: s.setCommandPaletteOpen,
    setSettingsOpen: s.setSettingsOpen,
    setConflictCleanupOpen: s.setConflictCleanupOpen,
    showPreview: s.showPreview,
    setShowPreview: s.setShowPreview,
    sidebarCollapsed: s.sidebarCollapsed,
    setSidebarCollapsed: s.setSidebarCollapsed,
    pluginCommands: s.pluginCommands,
    linkAutocompleteEnabled: s.linkAutocompleteEnabled,
    setLinkAutocompleteEnabled: s.setLinkAutocompleteEnabled,
    calloutsEnabled: s.calloutsEnabled,
    setCalloutsEnabled: s.setCalloutsEnabled,
    setGraphViewOpen: s.setGraphViewOpen,
    setKanbanViewOpen: s.setKanbanViewOpen,
    rightSidebarTab: s.rightSidebarTab,
    setRightSidebarTab: s.setRightSidebarTab,
    activeNoteId: s.activeNoteId,
    toggleStar: s.toggleStar,
    starredNoteIds: s.starredNoteIds,
    vimMode: s.vimMode,
    setVimMode: s.setVimMode,
    privacyGlassesEnabled: s.privacyGlassesEnabled,
    setPrivacyGlassesEnabled: s.setPrivacyGlassesEnabled,
    setEditorMode: s.setEditorMode,
    outboundWebhooks: s.outboundWebhooks,
    incomingInboxFolder: s.incomingInboxFolder,
    incomingInboxTargetFolder: s.incomingInboxTargetFolder,
  })));

  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const isDesktop = getBridge().platform === "electron";
  const activeNoteObj = useMemo(
    () => (activeNoteId ? notes.find((n) => n.id === activeNoteId) ?? null : null),
    [notes, activeNoteId],
  );

  const commands = useMemo<Command[]>(() => [
    { id: "new-note", label: "New Note", icon: <Plus size={14} />, shortcut: "Ctrl+N", action: () => { setCommandPaletteOpen(false); onNewNote(); } },
    ...(onNewWindow ? [{ id: "new-window", label: "Open New Window", icon: <ExternalLink size={14} />, shortcut: "Ctrl+Shift+N", action: () => { setCommandPaletteOpen(false); onNewWindow(); } }] : []),
    { id: "daily-note", label: "Open Daily Note", icon: <Calendar size={14} />, shortcut: "Ctrl+D", action: () => { setCommandPaletteOpen(false); onNewDailyNote(); } },
    { id: "toggle-preview", label: showPreview ? "Hide Preview" : "Show Split Preview", icon: showPreview ? <EyeOff size={14} /> : <Eye size={14} />, shortcut: "Ctrl+E", action: () => { setShowPreview(!showPreview); setCommandPaletteOpen(false); } },
    { id: "toggle-sidebar", label: sidebarCollapsed ? "Show Sidebar" : "Hide Sidebar", icon: <Columns size={14} />, shortcut: "Ctrl+\\", action: () => { setSidebarCollapsed(!sidebarCollapsed); setCommandPaletteOpen(false); } },
    { id: "settings", label: "Open Settings", icon: <Settings size={14} />, action: () => { setCommandPaletteOpen(false); setSettingsOpen(true); } },
    { id: "settings-connectors", label: "Configure Webhooks, Slack & Zapier", icon: <Plug size={14} />, action: () => { setCommandPaletteOpen(false); window.dispatchEvent(new CustomEvent("grimoire:open-settings", { detail: { category: "connectors" } })); } },
    ...(isDesktop && vaultPath ? [{
      id: "scan-incoming-inbox",
      label: "Scan Automation Drop-Inbox Now",
      icon: <FolderInput size={14} />,
      action: () => {
        setCommandPaletteOpen(false);
        void incomingInboxLock.runCoalesced(async () => {
          try {
            const res = await invoke<{ processed: number; failed: number; malformed?: number; notes: string[] }>("connectors:scan-incoming-inbox", {
              vault: vaultPath,
              inboxFolder: incomingInboxFolder,
              targetFolder: incomingInboxTargetFolder,
            });
            let msg: string;
            let toastType: "success" | "error" | "info";
            if (res.failed > 0 && res.processed > 0) {
              msg = `Imported ${res.processed} item${res.processed === 1 ? "" : "s"} from ${incomingInboxFolder} (${res.failed} failed).`;
              toastType = "error";
            } else if (res.failed > 0) {
              msg = `Automation inbox scan had ${res.failed} failure${res.failed === 1 ? "" : "s"} in ${incomingInboxFolder}.`;
              toastType = "error";
            } else if (res.processed > 0) {
              msg = `Imported ${res.processed} item${res.processed === 1 ? "" : "s"} from ${incomingInboxFolder}.`;
              toastType = "success";
            } else {
              msg = `No new files in ${incomingInboxFolder}.`;
              toastType = "info";
            }
            window.dispatchEvent(new CustomEvent("grimoire:toast", { detail: { message: msg, type: toastType } }));
          } catch (err) {
            window.dispatchEvent(new CustomEvent("grimoire:toast", { detail: { message: `Inbox scan failed: ${err instanceof Error ? err.message : String(err)}`, type: "error" } }));
          }
        });
      },
    }] : []),
    ...(isDesktop && activeNoteObj && activeNoteObj.path.toLowerCase().endsWith(".md")
      ? outboundWebhooks.filter((t) => t.enabled).flatMap((t) => [
          {
            id: `webhook-send-${t.id}`,
            label: `Send Note to ${t.name}`,
            icon: <Send size={14} />,
            action: () => { setCommandPaletteOpen(false); void sendNoteToOutboundTarget(activeNoteObj, t); },
          },
          ...(t.mode !== "tasks" ? [{
            id: `webhook-tasks-${t.id}`,
            label: `Send Open Tasks to ${t.name}`,
            icon: <CheckSquare size={14} />,
            action: () => { setCommandPaletteOpen(false); void sendNoteToOutboundTarget(activeNoteObj, t, { modeOverride: "tasks" }); },
          }] : []),
        ])
      : []),
    { id: "cleanup-conflicts", label: "Clean Up Conflict Files", icon: <Trash2 size={14} />, action: () => { setCommandPaletteOpen(false); setConflictCleanupOpen(true); } },
    { id: "export-pdf", label: "Export to PDF", icon: <Download size={14} />, action: () => { setCommandPaletteOpen(false); onExportPdf(); } },
    { id: "export-html", label: "Export Note as HTML", icon: <Download size={14} />, action: () => { setCommandPaletteOpen(false); onExportHtml(); } },
    { id: "export-md", label: "Export Note as Markdown", icon: <Download size={14} />, action: () => { setCommandPaletteOpen(false); onExportMarkdown(); } },
    { id: "toggle-autocomplete", label: linkAutocompleteEnabled ? "Disable [[Link]] Autocomplete" : "Enable [[Link]] Autocomplete", icon: <span style={{ fontSize: 10, fontWeight: 700 }}>[[</span>, action: () => { setLinkAutocompleteEnabled(!linkAutocompleteEnabled); setCommandPaletteOpen(false); } },
    { id: "toggle-callouts", label: calloutsEnabled ? "Disable Callouts" : "Enable Callouts", icon: <span style={{ fontSize: 10, fontWeight: 700 }}>!</span>, action: () => { setCalloutsEnabled(!calloutsEnabled); setCommandPaletteOpen(false); } },
    { id: "open-graph", label: "Open Graph View", icon: <GitFork size={14} />, action: () => { setCommandPaletteOpen(false); setGraphViewOpen(true); } },
    { id: "open-kanban", label: "Open Kanban Board", icon: <Kanban size={14} />, action: () => { setCommandPaletteOpen(false); setKanbanViewOpen(true); } },
    { id: "panel-outline",     label: "Panel: Outline",           icon: <List size={14} />,         action: () => { setRightSidebarTab(rightSidebarTab === "outline"     ? null : "outline");     setCommandPaletteOpen(false); } },
    { id: "panel-connections", label: "Panel: Smart Connections", icon: <Sparkles size={14} />,      action: () => { setRightSidebarTab(rightSidebarTab === "connections" ? null : "connections"); setCommandPaletteOpen(false); } },
    { id: "panel-ai-links",    label: "Panel: AI Link Suggest",   icon: <ExternalLink size={14} />,  action: () => { setRightSidebarTab(rightSidebarTab === "ai-links"    ? null : "ai-links");    setCommandPaletteOpen(false); } },
    { id: "panel-backlinks",   label: "Panel: Backlinks",         icon: <Columns size={14} />,       action: () => { setRightSidebarTab(rightSidebarTab === "backlinks"   ? null : "backlinks");   setCommandPaletteOpen(false); } },
    { id: "panel-outgoing",    label: "Panel: Outgoing Links",    icon: <ExternalLink size={14} />,  action: () => { setRightSidebarTab(rightSidebarTab === "outgoing"    ? null : "outgoing");    setCommandPaletteOpen(false); } },
    { id: "panel-ai",          label: "Panel: AI Assistant",      icon: <Sparkles size={14} />,      action: () => { setRightSidebarTab(rightSidebarTab === "ai"          ? null : "ai");          setCommandPaletteOpen(false); } },
    { id: "panel-calendar",    label: "Panel: Calendar",          icon: <Calendar size={14} />,      action: () => { setRightSidebarTab(rightSidebarTab === "calendar"    ? null : "calendar");    setCommandPaletteOpen(false); } },
    { id: "panel-tasks",       label: "Panel: Tasks",             icon: <CheckSquare size={14} />,   action: () => { setRightSidebarTab(rightSidebarTab === "tasks"       ? null : "tasks");       setCommandPaletteOpen(false); } },
    { id: "panel-git",         label: "Panel: Git",               icon: <GitBranch size={14} />,     action: () => { setRightSidebarTab(rightSidebarTab === "git"         ? null : "git");         setCommandPaletteOpen(false); } },
    { id: "panel-tags",        label: "Panel: Tags",              icon: <Star size={14} />,          action: () => { setRightSidebarTab(rightSidebarTab === "tags"        ? null : "tags");        setCommandPaletteOpen(false); } },
    { id: "force-save", label: "Force Save", icon: <Download size={14} />, shortcut: "Ctrl+S", action: () => { onForceSave?.(); setCommandPaletteOpen(false); } },
    { id: "close-tab", label: "Close Current Tab", icon: <EyeOff size={14} />, shortcut: "Ctrl+W", action: () => { const tabId = useStore.getState().activeTabId; if (tabId) useStore.getState().closeTab(tabId); setCommandPaletteOpen(false); } },
    { id: "toggle-vim", label: vimMode ? "Disable Vim Mode" : "Enable Vim Mode", icon: <span style={{ fontSize: 10, fontWeight: 700, fontFamily: "monospace" }}>VI</span>, action: () => { setVimMode(!vimMode); setCommandPaletteOpen(false); } },
    { id: "toggle-privacy", label: privacyGlassesEnabled ? "Disable Privacy Glasses" : "Enable Privacy Glasses", icon: <EyeOff size={14} />, action: () => { setPrivacyGlassesEnabled(!privacyGlassesEnabled); setCommandPaletteOpen(false); } },
    { id: "mode-edit", label: "Switch to Edit Mode", icon: <Plus size={14} />, action: () => { setEditorMode("edit"); setCommandPaletteOpen(false); } },
    { id: "mode-read", label: "Switch to Reading Mode", icon: <Eye size={14} />, action: () => { setEditorMode("read"); setCommandPaletteOpen(false); } },
    { id: "mode-source", label: "Switch to Source Mode", icon: <Settings size={14} />, action: () => { setEditorMode("source"); setCommandPaletteOpen(false); } },
    ...(activeNoteId ? [{ id: "toggle-star", label: starredNoteIds.includes(activeNoteId) ? "Unstar Current Note" : "Star Current Note", icon: <Star size={14} />, action: () => { toggleStar(activeNoteId); setCommandPaletteOpen(false); } }] : []),
    { id: "random-note", label: "Open Random Note", icon: <Shuffle size={14} />, action: () => { setCommandPaletteOpen(false); onRandomNote(); } },
    { id: "template-meeting", label: "New Note: Meeting Notes", icon: <BookOpen size={14} />, action: () => { setCommandPaletteOpen(false); onNewNoteFromTemplate("meeting"); } },
    { id: "template-project", label: "New Note: Project", icon: <BookOpen size={14} />, action: () => { setCommandPaletteOpen(false); onNewNoteFromTemplate("project"); } },
    { id: "template-research", label: "New Note: Research", icon: <BookOpen size={14} />, action: () => { setCommandPaletteOpen(false); onNewNoteFromTemplate("research"); } },
    { id: "template-zettel", label: "New Note: Zettel (Concept)", icon: <BookOpen size={14} />, action: () => { setCommandPaletteOpen(false); onNewNoteFromTemplate("zettel"); } },
    { id: "template-journal", label: "New Note: Journal Entry", icon: <BookOpen size={14} />, action: () => { setCommandPaletteOpen(false); onNewNoteFromTemplate("journal"); } },
    ...(onInsertTemplate ? [{ id: "insert-template", label: "Insert Template at Cursor", icon: <BookOpen size={14} />, action: () => { setCommandPaletteOpen(false); onInsertTemplate(); } }] : []),
    ...(onAnalyzeNote ? [{ id: "analyze-note", label: "AI: Analyze Active Note", icon: <Sparkles size={14} />, action: () => { setCommandPaletteOpen(false); onAnalyzeNote(); } }] : []),
    ...(onConsolidateVault ? [{ id: "consolidate-vault", label: "AI: Consolidate Vault by Tag", icon: <Sparkles size={14} />, action: () => { setCommandPaletteOpen(false); onConsolidateVault(); } }] : []),
    ...(onTranscribeAudio ? [{ id: "transcribe-audio", label: "Transcribe Audio to Note", icon: <Mic size={14} />, action: () => { setCommandPaletteOpen(false); onTranscribeAudio(); } }] : []),
    ...(onFileRecovery ? [{ id: "file-recovery", label: "File Recovery & Vault Trash", icon: <Trash2 size={14} />, action: () => { setCommandPaletteOpen(false); onFileRecovery(); } }] : []),
    ...(onQuickCapture ? [{ id: "quick-capture", label: "Quick Capture to Daily Note / Inbox", icon: <Sparkles size={14} />, shortcut: "Ctrl+Shift+G", action: () => { setCommandPaletteOpen(false); onQuickCapture(); } }] : []),
    ...(onNewCanvas ? [{ id: "new-canvas", label: "New Spatial Canvas (.canvas)", icon: <Plus size={14} />, action: () => { setCommandPaletteOpen(false); onNewCanvas(); } }] : []),
    ...(onNewHtmlVisual ? [{ id: "new-html-visual", label: "New HTML Visual (.html)", icon: <Plus size={14} />, action: () => { setCommandPaletteOpen(false); onNewHtmlVisual(); } }] : []),
  ], [
    setCommandPaletteOpen, onNewNote, onNewWindow, onNewDailyNote, showPreview, setShowPreview,
    sidebarCollapsed, setSidebarCollapsed, setSettingsOpen, setConflictCleanupOpen, onExportPdf, onExportHtml,
    onExportMarkdown, linkAutocompleteEnabled, setLinkAutocompleteEnabled, calloutsEnabled,
    setCalloutsEnabled, setGraphViewOpen, setKanbanViewOpen, rightSidebarTab, setRightSidebarTab,
    onForceSave, vimMode, setVimMode, privacyGlassesEnabled, setPrivacyGlassesEnabled,
    setEditorMode, activeNoteId, starredNoteIds, toggleStar, onRandomNote,
    onNewNoteFromTemplate, onInsertTemplate, onTranscribeAudio, onConsolidateVault, onAnalyzeNote,
    onFileRecovery, onQuickCapture, onNewCanvas, onNewHtmlVisual,
    isDesktop, vaultPath, activeNoteObj, outboundWebhooks, incomingInboxFolder, incomingInboxTargetFolder,
  ]);

  const filteredNotes = useMemo<Note[]>(() => {
    if (!query) return [];
    const q = query.toLowerCase();
    const prefixHits: Note[] = [];
    const subHits: Note[] = [];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const lower = n.title.toLowerCase();
      if (lower.startsWith(q)) {
        prefixHits.push(n);
        if (prefixHits.length >= 15) return prefixHits;
      } else if (subHits.length < 15 && lower.includes(q)) {
        subHits.push(n);
      }
    }
    return prefixHits.length >= 15 ? prefixHits : prefixHits.concat(subHits).slice(0, 15);
  }, [query, notes]);

  const filteredCommands = useMemo<Command[]>(() => {
    if (!query) return commands;
    const q = query.toLowerCase();
    return commands.filter((c: Command) => c.label.toLowerCase().includes(q));
  }, [query, commands]);

  const pluginAsCommands = useMemo<Command[]>(() => (query
    ? pluginCommands.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()))
    : pluginCommands
  ).map((pc) => ({
    id: pc.id,
    label: pc.label,
    icon: <span style={{ fontSize: 9, color: "var(--mauve)", fontWeight: 700 }}>P</span>,
    shortcut: pc.shortcut,
    action: () => { setCommandPaletteOpen(false); pc.handler(); },
  })), [query, pluginCommands, setCommandPaletteOpen]);

  const allCommands = useMemo(() => [...filteredCommands, ...pluginAsCommands], [filteredCommands, pluginAsCommands]);

  type Item = { type: "note"; note: Note } | { type: "command"; command: Command };
  const items = useMemo<Item[]>(() => [
    ...filteredNotes.map((n: Note): Item => ({ type: "note", note: n })),
    ...allCommands.map((c: Command): Item => ({ type: "command", command: c })),
  ], [filteredNotes, allCommands]);

  const runItem = useCallback((item: Item) => {
    if (item.type === "note") {
      openNoteRespectingSetting(item.note.id);
      setCommandPaletteOpen(false);
    } else {
      item.command.action();
    }
  }, [openNoteRespectingSetting, setCommandPaletteOpen]);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCommandPaletteOpen(false);
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelected((s) => Math.min(s + 1, items.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelected((s) => Math.max(s - 1, 0));
      } else if (e.key === "Enter" && items[selected]) {
        e.preventDefault();
        runItem(items[selected]);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [items, selected, setCommandPaletteOpen, runItem]);

  // Scroll selected into view
  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${selected}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  return (
    <div style={styles.overlay} onClick={() => setCommandPaletteOpen(false)}>
      <div style={styles.palette} onClick={(e) => e.stopPropagation()}>
        <div style={styles.searchRow}>
          <Search size={14} color="var(--muted)" />
          <input
            ref={inputRef}
            style={styles.input}
            placeholder="Search notes & commands…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            role="combobox"
            aria-expanded={true}
            aria-controls="palette-listbox"
            aria-autocomplete="list"
            aria-activedescendant={items[selected] ? `palette-item-${selected}` : undefined}
          />
          <span style={styles.esc}>ESC</span>
        </div>

        <div ref={listRef} id="palette-listbox" role="listbox" style={styles.list}>
          {items.length === 0 && (
            <p style={styles.empty}>No results</p>
          )}

          {filteredNotes.length > 0 && (
            <div style={styles.section}>
              <span style={styles.sectionLabel}>NOTES</span>
              {filteredNotes.map((note: Note, i: number) => (
                <button
                  key={note.id}
                  id={`palette-item-${i}`}
                  data-idx={i}
                  role="option"
                  aria-selected={selected === i}
                  style={{ ...styles.item, ...(selected === i ? styles.itemSelected : {}) }}
                  onClick={() => runItem({ type: "note", note })}
                  onMouseEnter={() => setSelected(i)}
                >
                  <FileText size={13} color="var(--blue)" />
                  <span style={styles.itemLabel}>{note.title}</span>
                  <span style={styles.itemMeta}>{note.wordCount}w</span>
                </button>
              ))}
            </div>
          )}

          {allCommands.length > 0 && (
            <div style={styles.section}>
              <span style={styles.sectionLabel}>COMMANDS</span>
              {allCommands.map((cmd: Command, i: number) => {
                const idx = filteredNotes.length + i;
                return (
                  <button
                    key={cmd.id}
                    id={`palette-item-${idx}`}
                    data-idx={idx}
                    role="option"
                    aria-selected={selected === idx}
                    style={{ ...styles.item, ...(selected === idx ? styles.itemSelected : {}) }}
                    onClick={() => runItem({ type: "command", command: cmd })}
                    onMouseEnter={() => setSelected(idx)}
                  >
                    <span style={{ color: "var(--mauve)", display: "flex", alignItems: "center" }}>{cmd.icon}</span>
                    <span style={styles.itemLabel}>{cmd.label}</span>
                    {cmd.shortcut && <span style={styles.shortcut}>{cmd.shortcut}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000,
    display: "flex", alignItems: "flex-start", justifyContent: "center", paddingTop: 80,
  },
  palette: {
    width: 540, maxWidth: "calc(100vw - 32px)", maxHeight: 440, background: "var(--surface)",
    border: "1px solid var(--overlay)", borderRadius: 10,
    display: "flex", flexDirection: "column", overflow: "hidden",
    boxShadow: "0 24px 60px rgba(0,0,0,0.5)",
  },
  searchRow: {
    display: "flex", alignItems: "center", gap: 8, padding: "12px 14px",
    borderBottom: "1px solid var(--overlay)",
  },
  input: {
    flex: 1, fontSize: 14, color: "var(--text)",
  },
  esc: {
    fontSize: 10, color: "var(--muted)", background: "var(--overlay)",
    padding: "2px 5px", borderRadius: 4,
  },
  list: { overflowY: "auto", padding: "4px 0", maxHeight: 380 },
  section: { padding: "4px 0" },
  sectionLabel: {
    display: "block", fontSize: 9, letterSpacing: "0.1em",
    color: "var(--muted)", padding: "4px 14px 2px", fontWeight: 600,
  },
  item: {
    display: "flex", alignItems: "center", gap: 8, width: "100%",
    padding: "7px 14px", fontSize: 13, color: "var(--subtext)", cursor: "pointer",
    textAlign: "left",
  },
  itemSelected: { background: "var(--overlay)", color: "var(--text)" },
  itemLabel: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  itemMeta: { fontSize: 10, color: "var(--muted)" },
  shortcut: {
    fontSize: 10, color: "var(--muted)", background: "var(--overlay)",
    padding: "1px 5px", borderRadius: 3, whiteSpace: "nowrap",
  },
  empty: { padding: 16, textAlign: "center", color: "var(--muted)", fontSize: 12 },
};
