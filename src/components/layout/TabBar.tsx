import React, { useRef, useCallback, useState, useEffect, useMemo, type DragEvent } from "react";
import { Plus, X, Pin, ChevronLeft, ChevronRight, PanelRight } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import ContextMenu, { MenuItemDef } from "@/components/ContextMenu";
import { computeTabScrollState, scrollTabStrip } from "@/lib/tabScroll";
import { buildTabMenu } from "@/components/menus/noteMenus";
import { isMobilePlatform } from "@/lib/noteActions";

interface TabBarProps {
  onNewNote: () => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  noteId: string;
}

export default function TabBar({ onNewNote }: TabBarProps) {
  const {
    notes,
    openTabs,
    activeTabId,
    setActiveTab,
    reorderTabs,
    closeTab,
    isPinned,
    pinnedTabIds,
    tabStackingEnabled,
    starredNoteIds,
    rightSidebarTab,
    setRightSidebarTab,
    lastRightSidebarTab,
    newTabBehavior,
    editorMode,
    vimMode,
    readOnlyNoteIds,
  } = useStore(useShallow((s) => ({
    notes: s.notes,
    openTabs: s.openTabs,
    activeTabId: s.activeTabId,
    setActiveTab: s.setActiveTab,
    reorderTabs: s.reorderTabs,
    closeTab: s.closeTab,
    isPinned: s.isPinned,
    pinnedTabIds: s.pinnedTabIds,
    tabStackingEnabled: s.tabStackingEnabled,
    starredNoteIds: s.starredNoteIds,
    rightSidebarTab: s.rightSidebarTab,
    setRightSidebarTab: s.setRightSidebarTab,
    lastRightSidebarTab: s.lastRightSidebarTab,
    newTabBehavior: s.newTabBehavior,
    editorMode: s.editorMode,
    vimMode: s.vimMode,
    readOnlyNoteIds: s.readOnlyNoteIds,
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

  // Shared with the file explorer, the note menu and the editor menus
  // (components/menus/noteMenus.tsx) so every menu offers the same actions.
  const buildMenuItems = useCallback(
    (noteId: string): MenuItemDef[] => {
      const note = notes.find((n) => n.id === noteId);
      if (!note) return [];
      const idx = openTabs.indexOf(noteId);
      const unpinned = openTabs.filter((id) => !pinnedTabIds.includes(id));
      return buildTabMenu({
        surface: "tab",
        note,
        mobile: isMobilePlatform(),
        starred: starredNoteIds.includes(noteId),
        pinned: isPinned(noteId),
        editorMode,
        hasOtherTabs: unpinned.some((id) => id !== noteId),
        hasTabsToRight: idx >= 0 && openTabs.slice(idx + 1).some((id) => !pinnedTabIds.includes(id)),
        vimActive: vimMode && editorMode === "edit" && !readOnlyNoteIds.includes(noteId),
        locked: readOnlyNoteIds.includes(noteId),
      });
    },
    [notes, openTabs, pinnedTabIds, starredNoteIds, isPinned, editorMode, vimMode, readOnlyNoteIds],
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
