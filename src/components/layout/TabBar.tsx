import React, { useRef, useCallback, useState, useEffect, useMemo, type DragEvent } from "react";
import { Plus, X, Pin, ChevronLeft, ChevronRight, PanelRight } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import ContextMenu, { MenuItemDef } from "@/components/ContextMenu";
import { deleteNoteFile } from "@/lib/vault";
import { renameNoteAndLinks } from "@/lib/liveContent";
import { appPrompt, appConfirm, appAlert } from "@/components/ui/AppDialog";
import { openFolderPicker } from "@/components/ui/FolderPicker";
import { computeTabScrollState, scrollTabStrip } from "@/lib/tabScroll";
import { buildRenamedPath, isCustomViewerFile } from "@/lib/fileTypes";

interface TabBarProps {
  onNewNote: () => void;
  onOpenInNewWindow?: (noteId: string) => void;
  onExportPdf?: () => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  noteId: string;
}

export default function TabBar({ onNewNote, onOpenInNewWindow, onExportPdf }: TabBarProps) {
  const {
    notes,
    openTabs,
    activeTabId,
    setActiveTab,
    reorderTabs,
    closeTab,
    isPinned,
    pinTab,
    unpinTab,
    pinnedTabIds,
    tabStackingEnabled,
    toggleStar,
    starredNoteIds,
    deleteNote,
    renameNote,
    vaultPath,
    rightSidebarTab,
    setRightSidebarTab,
    lastRightSidebarTab,
    newTabBehavior,
  } = useStore(useShallow((s) => ({
    notes: s.notes,
    openTabs: s.openTabs,
    activeTabId: s.activeTabId,
    setActiveTab: s.setActiveTab,
    reorderTabs: s.reorderTabs,
    closeTab: s.closeTab,
    isPinned: s.isPinned,
    pinTab: s.pinTab,
    unpinTab: s.unpinTab,
    pinnedTabIds: s.pinnedTabIds,
    tabStackingEnabled: s.tabStackingEnabled,
    toggleStar: s.toggleStar,
    starredNoteIds: s.starredNoteIds,
    deleteNote: s.deleteNote,
    renameNote: s.renameNote,
    vaultPath: s.vaultPath,
    rightSidebarTab: s.rightSidebarTab,
    setRightSidebarTab: s.setRightSidebarTab,
    lastRightSidebarTab: s.lastRightSidebarTab,
    newTabBehavior: s.newTabBehavior,
  })));

  const wrapperRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [hasOverflow, setHasOverflow] = useState(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const [tabWidth, setTabWidth] = useState<number | null>(null); // null means use default max

  const handleClose = useCallback(
    (e: React.MouseEvent, noteId: string) => {
      e.stopPropagation();
      closeTab(noteId);
    },
    [closeTab],
  );

  const handleMouseDown = useCallback(
    (e: React.MouseEvent, noteId: string) => {
      // Middle-click closes tab
      if (e.button === 1) {
        e.preventDefault();
        closeTab(noteId);
      }
    },
    [closeTab],
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent, noteId: string) => {
      e.preventDefault();
      e.stopPropagation();
      setCtxMenu({ x: e.clientX, y: e.clientY, noteId });
    },
    [],
  );

  const buildMenuItems = useCallback(
    (noteId: string): MenuItemDef[] => {
      const note = notes.find((n) => n.id === noteId);
      if (!note) return [];

      const pinned = isPinned(noteId);
      const starred = starredNoteIds.includes(noteId);

      return [
        {
          label: "Close",
          shortcut: "Ctrl+W",
          onClick: () => closeTab(noteId, true),
        },
        { label: "", separator: true },
        {
          label: pinned ? "Unpin" : "Pin",
          onClick: () => (pinned ? unpinTab(noteId) : pinTab(noteId)),
        },
        { label: "", separator: true },
        {
          label: "Split right",
          onClick: () => { useStore.getState().setSplitNoteId(noteId); },
        },
        {
          label: "Open in new window",
          disabled: !onOpenInNewWindow,
          onClick: () => onOpenInNewWindow?.(noteId),
        },
        { label: "", separator: true },
        {
          label: "Rename...",
          onClick: async () => {
            const rawTitle = await appPrompt("Rename note:", note.title);
            const newTitle = rawTitle?.replace(/[/\\]/g, "-").trim() || null;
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
                renameNote(noteId, newPath, newTitle, newPath);
              }
            }
          },
        },
        {
          label: "Move file to...",
          onClick: async () => {
            if (!vaultPath) return;
            try {
              const { invoke } = await import("@/lib/bridge");
              const folders: string[] = await invoke("list_vault_folders", { path: vaultPath, showHiddenFolders: useStore.getState().showHiddenFolders });
              const currentFolder = note.path.includes("/") ? note.path.substring(0, note.path.lastIndexOf("/")) : "";
              const target = await openFolderPicker({
                title: `Move "${note.title}" to...`,
                folders,
                currentPath: currentFolder,
              });
              if (target === null) return;
              const filename = note.path.split("/").pop() || note.path;
              const newPath = target ? `${target}/${filename}` : filename;
              if (newPath !== note.path) {
                const exists = useStore.getState().notes.some((n) => n.path.toLowerCase() === newPath.toLowerCase());
                if (exists) {
                  await appAlert(`A file named "${newPath}" already exists.`);
                  return;
                }
                const { failed } = await renameNoteAndLinks(vaultPath, note, newPath, note.title);
                if (failed.length > 0) {
                  await appAlert(`Moved, but links in ${failed.length} note(s) could not be updated:\n${failed.join("\n")}`);
                }
              }
            } catch (err) {
              console.error("Move file error:", err);
              await appAlert(`Couldn't move "${note.title}": ${err instanceof Error ? err.message : String(err)}`);
            }
          },
        },
        {
          label: starred ? "Remove bookmark" : "Bookmark",
          onClick: () => toggleStar(noteId),
        },
        { label: "", separator: true },
        {
          label: "Export to PDF...",
          disabled: isCustomViewerFile(note.path) || !onExportPdf,
          onClick: () => {
            if (useStore.getState().activeTabId !== noteId) {
              setActiveTab(noteId);
              requestAnimationFrame(() => onExportPdf?.());
            } else {
              onExportPdf?.();
            }
          },
        },
        {
          label: "Find / Replace...",
          disabled: isCustomViewerFile(note.path),
          onClick: () => {
            if (useStore.getState().activeTabId !== noteId) {
              setActiveTab(noteId);
            }
            window.dispatchEvent(new CustomEvent("grimoire:open-findbar", { detail: { replace: false } }));
          },
        },
        { label: "", separator: true },
        {
          label: "Copy path",
          onClick: () => {
            void navigator.clipboard.writeText(note.path);
          },
        },
        {
          label: "Delete file",
          destructive: true,
          onClick: async () => {
            const confirmed = await appConfirm(
              `Delete "${note.title || "Untitled"}"? This cannot be undone.`,
            );
            if (confirmed) {
              deleteNote(noteId);
              if (vaultPath) {
                void deleteNoteFile(vaultPath, note.path);
              }
            }
          },
        },
      ];
    },
    [
      notes,
      isPinned,
      starredNoteIds,
      closeTab,
      unpinTab,
      pinTab,
      onOpenInNewWindow,
      setActiveTab,
      toggleStar,
      renameNote,
      deleteNote,
      vaultPath,
      onExportPdf,
    ],
  );

  const visibleTabs = useMemo(() => {
    const noteMap = new Map(notes.map((n) => [n.id, n]));
    const resolved: Array<{ id: string; index: number; note: (typeof notes)[number] }> = [];
    for (let index = 0; index < openTabs.length; index++) {
      const id = openTabs[index];
      const note = noteMap.get(id);
      if (note) {
        resolved.push({ id, index, note });
      }
    }
    return resolved;
  }, [notes, openTabs]);

  const stacked = tabStackingEnabled && visibleTabs.length > 0;
  const hasTabs = visibleTabs.length > 0;

  const handleDragStart = useCallback((e: DragEvent<HTMLDivElement>, index: number) => {
    e.dataTransfer.setData('text/plain', index.toString());
    e.dataTransfer.effectAllowed = 'move';
    setDraggingIndex(index);
  }, []);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverIndex(index);
  }, []);

  const handleDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    // Only reset if leaving the tab entirely (not moving to a child)
    const relatedTarget = e.relatedTarget as Node | null;
    if (!e.currentTarget.contains(relatedTarget)) {
      setDragOverIndex(null);
    }
  }, []);

  const handleDrop = useCallback((e: DragEvent<HTMLDivElement>, dropIndex: number) => {
    e.preventDefault();
    const dragIndex = parseInt(e.dataTransfer.getData('text/plain'), 10);
    if (!isNaN(dragIndex) && dragIndex !== dropIndex) {
      reorderTabs(dragIndex, dropIndex);
    }
    setDraggingIndex(null);
    setDragOverIndex(null);
  }, [reorderTabs]);

  const handleDragEnd = useCallback(() => {
    setDraggingIndex(null);
    setDragOverIndex(null);
  }, []);

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    const wrapper = wrapperRef.current;
    if (!el || !wrapper) return;

    const metrics = computeTabScrollState({
      wrapperWidth: wrapper.clientWidth,
      scrollLeft: el.scrollLeft,
      scrollClientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
      visibleTabCount: visibleTabs.length,
      stacked,
    });

    if (!metrics.hasOverflow && el.scrollLeft !== 0) {
      el.scrollLeft = 0;
    }

    setTabWidth(metrics.tabWidth);
    setHasOverflow(metrics.hasOverflow);
    setCanScrollLeft(metrics.canScrollLeft);
    setCanScrollRight(metrics.canScrollRight);
  }, [visibleTabs.length, stacked]);

  useEffect(() => {
    const el = scrollRef.current;
    const wrapper = wrapperRef.current;
    if (!el || !wrapper) return;

    updateScrollState();
    const rafId = window.requestAnimationFrame(() => updateScrollState());

    const handleScroll = () => updateScrollState();
    el.addEventListener('scroll', handleScroll, { passive: true });

    const resizeObserver = new ResizeObserver(() => updateScrollState());
    resizeObserver.observe(wrapper);
    resizeObserver.observe(el);

    return () => {
      window.cancelAnimationFrame(rafId);
      el.removeEventListener('scroll', handleScroll);
      resizeObserver.disconnect();
    };
  }, [updateScrollState, tabWidth, hasOverflow]);

  useEffect(() => {
    if (stacked || !activeTabId) return;
    const activeEl = tabRefs.current.get(activeTabId);
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    const rafId = window.requestAnimationFrame(() => updateScrollState());
    return () => window.cancelAnimationFrame(rafId);
  }, [activeTabId, stacked, visibleTabs.length, updateScrollState]);

  const handleScrollLeft = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const el = scrollRef.current;
    if (!el) return;
    scrollTabStrip(el, "left");
    updateScrollState();
  }, [updateScrollState]);

  const handleScrollRight = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const el = scrollRef.current;
    if (!el) return;
    scrollTabStrip(el, "right");
    updateScrollState();
  }, [updateScrollState]);

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (stacked || !hasOverflow) return;
    const el = scrollRef.current;
    if (!el) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
      e.preventDefault();
      updateScrollState();
    }
  }, [stacked, hasOverflow, updateScrollState]);

  return (
    <>
      <div className="grimoire-tab-bar" style={stacked ? barStyleStacked : barStyle}>
        {/* Tab scroll area */}
        {hasTabs && (
          <div ref={wrapperRef} style={{ display: "flex", flex: 1, alignItems: "stretch", minWidth: 0, overflow: "hidden" }}>
            {!stacked && hasOverflow && (
              <button
                type="button"
                onClick={handleScrollLeft}
                disabled={!canScrollLeft}
                style={{
                  ...scrollBtnStyle,
                  borderRight: "1px solid var(--overlay)",
                  opacity: canScrollLeft ? 1 : 0.35,
                  cursor: canScrollLeft ? "pointer" : "default",
                }}
                title="Scroll tabs left"
                aria-label="Scroll tabs left"
              >
                <ChevronLeft size={14} />
              </button>
            )}
            <div
              ref={scrollRef}
              role="tablist"
              onWheel={handleWheel}
              style={stacked ? scrollStyleStacked : scrollStyle}
            >
              {visibleTabs.map(({ id, index, note }) => {
                const active = id === activeTabId;
                const pinned = pinnedTabIds.includes(id);
                const tabTitle = note.title || "Untitled";
                const isDragging = draggingIndex === index;
                const isDragOver = dragOverIndex === index && draggingIndex !== index;
                const baseStyle = stacked ? tabStyleStacked : tabStyle;
                const tabStyleWithWidth = !stacked && tabWidth !== null ? { ...baseStyle, width: tabWidth } : baseStyle;
                return (
                  <div
                    key={id}
                    ref={(node) => {
                      if (node) {
                        tabRefs.current.set(id, node);
                      } else {
                        tabRefs.current.delete(id);
                      }
                    }}
                    role="tab"
                    aria-selected={active}
                    aria-label={tabTitle}
                    tabIndex={active ? 0 : -1}
                    draggable
                    onDragStart={(e) => handleDragStart(e, index)}
                    onDragOver={(e) => handleDragOver(e, index)}
                    onDragLeave={handleDragLeave}
                    onDrop={(e) => handleDrop(e, index)}
                    onDragEnd={handleDragEnd}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setActiveTab(id);
                      }
                    }}
                    style={{
                      ...tabStyleWithWidth,
                      background: isDragOver
                        ? 'var(--overlay)'
                        : active
                          ? "var(--surface0, var(--surface))"
                          : "var(--base, var(--bg))",
                      color: active ? "var(--text)" : "var(--subtext0, var(--muted))",
                      borderBottom: active
                        ? `2px solid ${pinned ? "var(--blue)" : "var(--mauve)"}`
                        : "2px solid transparent",
                      opacity: isDragging ? 0.5 : 1,
                      transition: 'opacity 0.15s',
                    }}
                    onClick={() => setActiveTab(id)}
                    onMouseDown={(e) => handleMouseDown(e, id)}
                    onContextMenu={(e) => handleContextMenu(e, id)}
                    title={tabTitle}
                  >
                    {pinned && (
                      <Pin size={10} style={{ flexShrink: 0, opacity: 0.7 }} />
                    )}
                    <span className="grimoire-tab-title" style={tabLabelStyle}>{note.title || "Untitled"}</span>
                    {!pinned && (
                      <button
                        type="button"
                        style={closeBtnStyle}
                        onClick={(e) => handleClose(e, id)}
                        onMouseDown={(e) => e.stopPropagation()}
                        title="Close tab"
                        aria-label={`Close ${tabTitle}`}
                      >
                        <X size={10} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {!stacked && hasOverflow && (
              <button
                type="button"
                onClick={handleScrollRight}
                disabled={!canScrollRight}
                style={{
                  ...scrollBtnStyle,
                  borderLeft: "1px solid var(--overlay)",
                  opacity: canScrollRight ? 1 : 0.35,
                  cursor: canScrollRight ? "pointer" : "default",
                }}
                title="Scroll tabs right"
                aria-label="Scroll tabs right"
              >
                <ChevronRight size={14} />
              </button>
            )}
          </div>
        )}

        {!hasTabs && <div style={{ flex: 1 }} />}

        {/* New note button */}
        <button
          type="button"
          style={addBtnStyle}
          onClick={() => {
            if (newTabBehavior === "home-dashboard") {
              useStore.getState().setActiveTab(null);
            } else {
              onNewNote();
            }
          }}
          title={newTabBehavior === "home-dashboard" ? "Go to home" : "New note"}
        >
          <Plus size={13} />
        </button>

        {/* Toggle right sidebar */}
        <button
          type="button"
          style={{
            ...addBtnStyle,
            color: rightSidebarTab ? "var(--lavender)" : "var(--muted)",
          }}
          onClick={() => {
            if (rightSidebarTab) {
              setRightSidebarTab(null);
            } else {
              setRightSidebarTab(lastRightSidebarTab || "outline");
            }
          }}
          title={rightSidebarTab ? "Hide right sidebar" : "Show right sidebar"}
        >
          <PanelRight size={13} />
        </button>
      </div>

      {/* Context menu */}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildMenuItems(ctxMenu.noteId)}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </>
  );
}

/* ── Styles ───────────────────────────────────────────────────────────── */

const barStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "stretch",
  height: 32,
  flexShrink: 0,
  background: "var(--bg)",
  borderBottom: "1px solid var(--overlay)",
  overflow: "hidden",
};

const barStyleStacked: React.CSSProperties = {
  display: "flex",
  alignItems: "stretch",
  flexShrink: 0,
  background: "var(--bg)",
  borderBottom: "1px solid var(--overlay)",
  overflow: "hidden",
  maxHeight: 200,
};

const scrollBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 24,
  height: "100%",
  flexShrink: 0,
  background: "var(--bg)",
  border: "none",
  color: "var(--subtext0, var(--muted))",
  padding: 0,
};

const scrollStyle: React.CSSProperties = {
  display: "flex",
  flex: 1,
  minWidth: 0,
  overflowX: "auto",
  overflowY: "hidden",
  scrollbarWidth: "none",
  position: "relative",
};

const scrollStyleStacked: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minWidth: 0,
  overflowX: "clip",
  overflowY: "auto",
  scrollbarWidth: "none",
  position: "relative",
};

const tabStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  padding: "0 10px",
  fontSize: 11,
  fontWeight: 500,
  cursor: "pointer",
  whiteSpace: "nowrap",
  flexShrink: 0,
  boxSizing: "border-box",
  maxWidth: 160,
  minWidth: 80,
  height: "100%",
  transition: "background 0.1s",
  background: "none",
  border: "none",
  borderRight: "1px solid var(--overlay)",
  userSelect: "none",
};

const tabStyleStacked: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  padding: "0 10px",
  fontSize: 11,
  fontWeight: 500,
  cursor: "pointer",
  whiteSpace: "nowrap",
  flexShrink: 0,
  width: "100%",
  minWidth: 0,
  height: 32,
  transition: "background 0.1s",
  background: "none",
  border: "none",
  borderBottom: "1px solid var(--overlay)",
};

const tabLabelStyle: React.CSSProperties = {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  flex: 1,
  minWidth: 0,
  textAlign: "left",
};

const closeBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
  width: 16,
  height: 16,
  borderRadius: 3,
  border: "none",
  background: "none",
  padding: 0,
  color: "inherit",
  opacity: 0.5,
  cursor: "pointer",
};

const addBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 32,
  flexShrink: 0,
  color: "var(--muted)",
  cursor: "pointer",
  background: "none",
  border: "none",
};
