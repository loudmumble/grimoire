import React, { useState, useRef, useEffect, useCallback } from "react";
import { invoke, WebviewWindow } from "@/lib/bridge";
import {
  MoreVertical,
  // Section 1 - View
  BookOpen, Code2,
  // Section 2 - Layout
  PanelRight, ExternalLink,
  // Section 3 - File Operations
  Pencil, FolderInput, Star, StarOff, Merge, FilePlus,
  // Section 4 - Export
  FileDown,
  // Section 5 - Search
  Search, Replace,
  // Section 6 - Copy Path
  Clipboard, FolderOpen, FileText,
  // Section 7 - Navigation
  History, GitFork, ArrowLeft, ExternalLink as OutgoingIcon,
  FileSearch, List,
  // Section 8 - System
  MonitorPlay, FolderSearch, Navigation, Trash2, X,
} from "lucide-react";
import { useStore, Note } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { deleteNoteFile, writeNote } from "@/lib/vault";
import { renameNoteAndLinks, getLiveNoteContent, applyNoteContentChange } from "@/lib/liveContent";
import { appPrompt, appConfirm, appAlert } from "@/components/ui/AppDialog";
import { openFolderPicker } from "@/components/ui/FolderPicker";
import { isCustomViewerFile, buildRenamedPath } from "@/lib/fileTypes";
import { openVersionHistory } from "@/components/ui/VersionHistory";

interface MenuSection {
  label?: string;
  items: MenuItem[];
}

interface MenuItem {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  destructive?: boolean;
  shortcut?: string;
}

interface NoteActionsMenuProps {
  note: Note;
  onExportPdf?: () => void;
}

export default function NoteActionsMenu({ note, onExportPdf }: NoteActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  const {
    vaultPath, vaultName, notes,
    setRightSidebarTab,
    setEditorMode,
    setShowPreview,
    starredNoteIds, toggleStar,
    renameNote, deleteNote,
    setGraphViewOpen,
    showFrontmatter, setShowFrontmatter,
    expandedFolders, toggleFolderExpanded,
    showPreview,
    setSplitNoteId,
  } = useStore(useShallow((s) => ({
    vaultPath: s.vaultPath, vaultName: s.vaultName, notes: s.notes,
    setRightSidebarTab: s.setRightSidebarTab,
    setEditorMode: s.setEditorMode,
    showPreview: s.showPreview,
    setShowPreview: s.setShowPreview, starredNoteIds: s.starredNoteIds,
    toggleStar: s.toggleStar, renameNote: s.renameNote, deleteNote: s.deleteNote,
    setGraphViewOpen: s.setGraphViewOpen,
    showFrontmatter: s.showFrontmatter, setShowFrontmatter: s.setShowFrontmatter,
    expandedFolders: s.expandedFolders, toggleFolderExpanded: s.toggleFolderExpanded,
    setSplitNoteId: s.setSplitNoteId,
  })));

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (
        menuRef.current && !menuRef.current.contains(e.target as Node) &&
        btnRef.current && !btnRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const escHandler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", handler);
    window.addEventListener("keydown", escHandler);
    return () => {
      window.removeEventListener("mousedown", handler);
      window.removeEventListener("keydown", escHandler);
    };
  }, [open]);

  const isStarred = starredNoteIds.includes(note.id);
  const ICON = 14;

  const doClose = useCallback(() => setOpen(false), []);

  // ── Action handlers ──────────────────────────────────────────────────

  const handleReadingView = () => {
    setEditorMode("read");
    doClose();
  };

  const handleSourceMode = () => {
    setEditorMode("source");
    doClose();
  };

  const handleSplitRight = () => {
    setShowPreview(true);
    doClose();
  };

  const handleOpenToRight = () => {
    setSplitNoteId(note.id);
    doClose();
  };

  // Note: vertical "Split Down" removed — the preview system only supports horizontal split

  const handleOpenNewWindow = () => {
    const label = `note-${note.id.replace(/[^a-zA-Z0-9]/g, '-')}`;
    const params = new URLSearchParams();
    if (vaultPath) params.set("vault", vaultPath);
    if (vaultName) params.set("name", vaultName);
    params.set("noteId", note.id);
    params.set("window", "secondary");
    new WebviewWindow(label, {
      title: `${note.title} — Grimoire`,
      width: 800,
      height: 600,
      minWidth: 400,
      minHeight: 300,
      decorations: false,
      url: `index.html?${params.toString()}`,
    });
    doClose();
  };

  const handleRename = async () => {
    const newTitle = await appPrompt("Rename note:", note.title);
    if (newTitle && newTitle !== note.title) {
      const newPath = buildRenamedPath(note.path, newTitle);
      if (vaultPath) {
        try {
          const { failed } = await renameNoteAndLinks(vaultPath, note, newPath, newTitle);
          if (failed.length > 0) await appAlert(`Renamed, but links in ${failed.length} note(s) could not be updated:\n${failed.join("\n")}`);
        } catch (err) {
          await appAlert(`Couldn't rename "${note.title}": ${err instanceof Error ? err.message : String(err)}`);
        }
      } else {
        renameNote(note.id, newPath, newTitle, newPath);
      }
    }
    doClose();
  };

  const handleMoveFile = async () => {
    if (!vaultPath) return doClose();
    try {
      const folders: string[] = await invoke("list_vault_folders", { path: vaultPath, showHiddenFolders: useStore.getState().showHiddenFolders });
      const currentFolder = note.path.includes("/") ? note.path.substring(0, note.path.lastIndexOf("/")) : "";
      const target = await openFolderPicker({
        title: `Move "${note.title}" to...`,
        folders,
        currentPath: currentFolder,
      });
      if (target === null) return doClose();
      const filename = note.path.split("/").pop() || note.path;
      const newPath = target ? `${target}/${filename}` : filename;
      if (newPath !== note.path) {
        await invoke("move_file", { vault: vaultPath, oldPath: note.path, newPath });
        renameNote(note.id, newPath, note.title, newPath);
      }
    } catch (err) {
      console.error("Move file error:", err);
    }
    doClose();
  };

  const handleBookmark = () => {
    toggleStar(note.id);
    doClose();
  };

  const handleMerge = async () => {
    if (!vaultPath || notes.length < 2) return doClose();
    const otherNotes = notes.filter(n => n.id !== note.id);
    const nameList = otherNotes.map((n, i) => `${i + 1}. ${n.title}`).join("\n");
    const choice = await appPrompt(
      `Merge another file into "${note.title}".\n\nSelect by number:\n${nameList}`,
      "1"
    );
    if (choice === null) return doClose();
    const idx = parseInt(choice, 10) - 1;
    if (idx >= 0 && idx < otherNotes.length) {
      const src = otherNotes[idx];
      // Both texts must be the REAL ones: notes[].content is "" for notes loaded
      // from disk, so merge used to append nothing — or, for an unopened target,
      // overwrite it with just the separator.
      try {
        const [targetText, srcText] = await Promise.all([
          getLiveNoteContent(vaultPath, note),
          getLiveNoteContent(vaultPath, src),
        ]);
        const merged = targetText.trimEnd() + "\n\n---\n\n" + `# Merged from: ${src.title}\n\n` + srcText;
        await writeNote(vaultPath, note.path, merged);
        applyNoteContentChange(note.id, merged);
        useStore.getState().markSaved(note.id);
      } catch (err) {
        await appAlert(`Couldn't merge: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    doClose();
  };

  const handleAddProperty = async () => {
    const key = await appPrompt("Property name (e.g., 'author', 'status'):");
    if (!key) return doClose();
    const value = await appPrompt(`Value for "${key}":`, "");
    if (value === null) return doClose();

    const fmRegex = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
    if (!vaultPath) return doClose();
    // Real text (in-memory, else disk) — "" here used to replace an unopened
    // note with a bare frontmatter block.
    let liveContent: string;
    try { liveContent = await getLiveNoteContent(vaultPath, note); }
    catch (err) { await appAlert(`Couldn't read "${note.title}": ${err instanceof Error ? err.message : String(err)}`); return doClose(); }
    const match = liveContent.match(fmRegex);
    let newContent: string;
    if (match) {
      // Insert property into existing frontmatter
      const fmBody = match[1];
      const updatedFm = fmBody.trimEnd() + `\n${key}: ${value}`;
      newContent = `---\n${updatedFm}\n---\n` + liveContent.slice(match[0].length);
    } else {
      // Create new frontmatter
      newContent = `---\n${key}: ${value}\n---\n\n` + liveContent;
    }
    try {
      await writeNote(vaultPath, note.path, newContent);
      applyNoteContentChange(note.id, newContent);
      useStore.getState().markSaved(note.id);
    } catch (err) {
      await appAlert(`Couldn't save property: ${err instanceof Error ? err.message : String(err)}`);
    }
    doClose();
  };

  const handleExportPdf = () => {
    doClose();
    onExportPdf?.();
  };

  const handleFind = () => {
    window.dispatchEvent(new CustomEvent("grimoire:open-findbar", { detail: { replace: false } }));
    doClose();
  };

  const handleReplace = () => {
    window.dispatchEvent(new CustomEvent("grimoire:open-findbar", { detail: { replace: true } }));
    doClose();
  };

  const handleCopyGrimoireUrl = () => {
    const vault = encodeURIComponent(vaultName || "Grimoire");
    const file = encodeURIComponent(note.path.replace(/\.md$/, ""));
    navigator.clipboard.writeText(`grimoire://open?vault=${vault}&file=${file}`);
    doClose();
  };

  const handleCopyVaultPath = () => {
    navigator.clipboard.writeText(note.path);
    doClose();
  };

  const handleCopyAbsolutePath = () => {
    const abs = vaultPath ? `${vaultPath}/${note.path}` : note.path;
    navigator.clipboard.writeText(abs);
    doClose();
  };

  const handleVersionHistory = () => {
    if (vaultPath) openVersionHistory({ note, vaultPath });
    doClose();
  };

  const handleVaultGitPanel = () => {
    setRightSidebarTab("git");
    doClose();
  };

  const handleLocalGraph = () => {
    setGraphViewOpen(true);
    doClose();
  };

  const handleBacklinksNav = () => {
    setRightSidebarTab("backlinks");
    doClose();
  };

  const handleOutgoing = () => {
    setRightSidebarTab("outgoing");
    doClose();
  };

  const handleFileProperties = () => {
    setShowFrontmatter(!showFrontmatter);
    doClose();
  };

  const handleOutline = () => {
    setRightSidebarTab("outline");
    doClose();
  };

  const handleOpenDefaultApp = async () => {
    if (!vaultPath) return doClose();
    const absPath = `${vaultPath}/${note.path}`;
    try {
      await invoke("open_in_default_app", { path: absPath });
    } catch (err) {
      console.error("Open in default app error:", err);
    }
    doClose();
  };

  const handleShowInExplorer = async () => {
    if (!vaultPath) return doClose();
    const absPath = `${vaultPath}/${note.path}`;
    try {
      await invoke("show_in_explorer", { path: absPath });
    } catch (err) {
      console.error("Show in explorer error:", err);
    }
    doClose();
  };

  const handleRevealInNavigation = () => {
    const store = useStore.getState();
    if (store.sidebarCollapsed) store.setSidebarCollapsed(false);
    store.setSidebarView("folders");
    // Expand all parent folders in the sidebar tree so the file is visible
    const parts = note.path.split("/");
    if (parts.length > 1) {
      let current = "";
      for (let i = 0; i < parts.length - 1; i++) {
        current = current ? `${current}/${parts[i]}` : parts[i];
        if (!expandedFolders.includes(current)) {
          toggleFolderExpanded(current);
        }
      }
    }
    // Scroll the sidebar item into view after a brief delay
    setTimeout(() => {
      const el = document.querySelector(`[data-note-id="${CSS.escape(note.id)}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        (el as HTMLElement).style.outline = "2px solid var(--mauve)";
        setTimeout(() => {
          (el as HTMLElement).style.outline = "";
        }, 1500);
      }
    }, 100);
    doClose();
  };

  const handleDeleteFile = async () => {
    const confirmed = await appConfirm(
      `Delete "${note.title || "Untitled"}"? This cannot be undone.`
    );
    if (confirmed) {
      deleteNote(note.id);
      if (vaultPath) {
        deleteNoteFile(vaultPath, note.path).catch(console.error);
      }
    }
    doClose();
  };

  // ── Build menu sections ────────────────────────────────────────────────

  const isCustomViewer = isCustomViewerFile(note.path);

  const sections: MenuSection[] = [
    ...(!isCustomViewer
      ? [
          {
            label: "View",
            items: [
              { label: "Reading View", icon: <BookOpen size={ICON} />, onClick: handleReadingView },
              { label: "Source Mode", icon: <Code2 size={ICON} />, onClick: handleSourceMode },
            ],
          },
        ]
      : []),
    {
      label: "Layout",
      items: [
        ...(!isCustomViewer && showPreview
          ? [
              {
                label: "Close Split Window",
                icon: <X size={ICON} />,
                onClick: () => {
                  setShowPreview(false);
                  doClose();
                },
              },
            ]
          : []),
        ...(!isCustomViewer
          ? [{ label: "Split Right", icon: <PanelRight size={ICON} />, onClick: handleSplitRight }]
          : []),
        { label: "Open to the Right (Reference)", icon: <PanelRight size={ICON} />, onClick: handleOpenToRight },
        { label: "Open in New Window", icon: <ExternalLink size={ICON} />, onClick: handleOpenNewWindow },
      ],
    },
    {
      label: "File Operations",
      items: [
        { label: "Rename...", icon: <Pencil size={ICON} />, onClick: handleRename },
        { label: "Move File To...", icon: <FolderInput size={ICON} />, onClick: handleMoveFile },
        {
          label: isStarred ? "Remove Bookmark" : "Bookmark",
          icon: isStarred ? <StarOff size={ICON} /> : <Star size={ICON} />,
          onClick: handleBookmark,
        },
        ...(!isCustomViewer
          ? [
              { label: "Merge Entire File With...", icon: <Merge size={ICON} />, onClick: handleMerge },
              { label: "Add File Property", icon: <FilePlus size={ICON} />, onClick: handleAddProperty },
            ]
          : []),
      ],
    },
    ...(!isCustomViewer
      ? [
          {
            label: "Export",
            items: [
              { label: "Export to PDF", icon: <FileDown size={ICON} />, onClick: handleExportPdf },
            ],
          },
          {
            label: "Search",
            items: [
              { label: "Find...", icon: <Search size={ICON} />, onClick: handleFind, shortcut: "Ctrl+F" },
              { label: "Replace...", icon: <Replace size={ICON} />, onClick: handleReplace, shortcut: "Ctrl+H" },
            ],
          },
        ]
      : []),
    {
      label: "Copy Path",
      items: [
        { label: "Copy Grimoire URL", icon: <Clipboard size={ICON} />, onClick: handleCopyGrimoireUrl },
        { label: "Copy Path from Vault Root", icon: <FolderOpen size={ICON} />, onClick: handleCopyVaultPath },
        { label: "Copy Absolute Path", icon: <FileText size={ICON} />, onClick: handleCopyAbsolutePath },
      ],
    },
    {
      label: "Navigation",
      items: [
        { label: "Open Version History", icon: <History size={ICON} />, onClick: handleVersionHistory },
        { label: "Source Control (Vault)", icon: <GitFork size={ICON} />, onClick: handleVaultGitPanel },
        { label: "Open Local Graph", icon: <GitFork size={ICON} />, onClick: handleLocalGraph },
        { label: "Open Backlinks Panel", icon: <ArrowLeft size={ICON} />, onClick: handleBacklinksNav },
        { label: "Open Outgoing Links Panel", icon: <OutgoingIcon size={ICON} />, onClick: handleOutgoing },
        ...(!isCustomViewer
          ? [
              { label: "Open File Properties Panel", icon: <FileSearch size={ICON} />, onClick: handleFileProperties },
              { label: "Open Outline Panel", icon: <List size={ICON} />, onClick: handleOutline },
            ]
          : []),
      ],
    },
    {
      label: "System",
      items: [
        { label: "Open in Default App", icon: <MonitorPlay size={ICON} />, onClick: handleOpenDefaultApp },
        { label: "Show in System Explorer", icon: <FolderSearch size={ICON} />, onClick: handleShowInExplorer },
        { label: "Reveal File in Navigation", icon: <Navigation size={ICON} />, onClick: handleRevealInNavigation },
        { label: "Delete File", icon: <Trash2 size={ICON} />, onClick: handleDeleteFile, destructive: true },
      ],
    },
  ];

  return (
    <div style={{ position: "relative", display: "inline-flex" }}>
      <button
        ref={btnRef}
        onClick={() => setOpen(!open)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label="Note actions"
        title="Note actions"
        style={triggerBtnStyle}
      >
        <MoreVertical size={16} />
      </button>

      {open && (
        <NoteActionsDropdown
          menuRef={menuRef}
          sections={sections}
          dividerStyle={dividerStyle}
          menuItemStyle={menuItemStyle}
        />
      )}

      <style>{`
        .note-actions-menu-item:hover {
          background: var(--overlay) !important;
        }
      `}</style>
    </div>
  );
}

// ── Dropdown sub-component with keyboard navigation ──────────────────────

function NoteActionsDropdown({
  menuRef,
  sections,
  dividerStyle,
  menuItemStyle,
}: {
  menuRef: React.RefObject<HTMLDivElement>;
  sections: MenuSection[];
  dividerStyle: React.CSSProperties;
  menuItemStyle: React.CSSProperties;
}) {
  // Flatten all items for keyboard navigation indexing
  const allItems = sections.flatMap((s) => s.items);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Auto-focus first item on open
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      itemRefs.current[0]?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusedIndex((prev) => {
          const next = prev < allItems.length - 1 ? prev + 1 : 0;
          itemRefs.current[next]?.focus();
          return next;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusedIndex((prev) => {
          const next = prev > 0 ? prev - 1 : allItems.length - 1;
          itemRefs.current[next]?.focus();
          return next;
        });
      }
    },
    [allItems.length],
  );

  let flatIndex = 0;

  return (
    <div ref={menuRef} style={menuStyle} className="note-actions-menu" role="menu" onKeyDown={handleKeyDown}>
      {sections.map((section, si) => (
        <React.Fragment key={si}>
          {si > 0 && <div style={dividerStyle} />}
          {section.items.map((item, ii) => {
            const idx = flatIndex++;
            return (
              <button
                key={ii}
                ref={(el) => { itemRefs.current[idx] = el; }}
                role="menuitem"
                tabIndex={focusedIndex === idx ? 0 : -1}
                style={{
                  ...menuItemStyle,
                  color: item.destructive ? "var(--red)" : "var(--text)",
                }}
                className="note-actions-menu-item"
                onClick={item.onClick}
                onMouseEnter={() => setFocusedIndex(idx)}
              >
                <span style={{ display: "flex", alignItems: "center", flexShrink: 0, width: 16, height: 16, opacity: 0.7 }}>
                  {item.icon}
                </span>
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {item.label}
                </span>
                {item.shortcut && (
                  <span style={{ color: "var(--muted)", fontSize: 10, marginLeft: 8, flexShrink: 0 }}>
                    {item.shortcut}
                  </span>
                )}
              </button>
            );
          })}
        </React.Fragment>
      ))}
    </div>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────

const triggerBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 26,
  height: 26,
  borderRadius: 4,
  border: "none",
  background: "transparent",
  color: "var(--muted)",
  cursor: "pointer",
  padding: 0,
  transition: "background 0.1s, color 0.1s",
};

const menuStyle: React.CSSProperties = {
  position: "absolute",
  top: "100%",
  right: 0,
  marginTop: 4,
  width: 260,
  maxHeight: "calc(100vh - 120px)",
  overflowY: "auto",
  background: "var(--surface)",
  border: "1px solid var(--overlay)",
  borderRadius: 8,
  boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
  zIndex: 9999,
  padding: "4px 0",
};

const menuItemStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  padding: "6px 12px",
  fontSize: 12,
  cursor: "pointer",
  border: "none",
  background: "transparent",
  textAlign: "left",
  borderRadius: 0,
  transition: "background 0.1s",
};

const dividerStyle: React.CSSProperties = {
  height: 1,
  background: "var(--overlay)",
  margin: "4px 8px",
};
