import { normalizeMenuItems } from "@/components/menus/menuModel";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from "react";

export interface MenuItemDef {
  /** Stable id used by the parity spec and tests (e.g. "file.export-pdf"). */
  id?: string;
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  onClick?: () => void;
  disabled?: boolean;
  destructive?: boolean;
  separator?: boolean;
  submenu?: MenuItemDef[];
  tooltip?: string;
  /** Leave the item out of the menu (separators around it are tidied up). */
  hidden?: boolean;
}

export interface ContextMenuProps {
  x: number;
  y: number;
  items: MenuItemDef[];
  onClose: () => void;
}

/* ── Submenu (recursive) ─────────────────────────────────────────────── */

function SubMenu({
  items,
  parentRect,
  onMouseEnterMenu,
  onMouseLeaveMenu,
  onCloseSelf,
}: {
  items: MenuItemDef[];
  parentRect: DOMRect;
  onMouseEnterMenu?: () => void;
  onMouseLeaveMenu?: () => void;
  onCloseSelf?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>(() => ({
    left: parentRect.right - 2,
    top: parentRect.top,
  }));
  const actionableIndices = items
    .map((item, idx) => (!item.separator && !item.disabled ? idx : -1))
    .filter((idx) => idx >= 0);
  const [focusedIndex, setFocusedIndex] = useState(() => actionableIndices[0] ?? -1);
  const [openSubmenuIndex, setOpenSubmenuIndex] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    let left = parentRect.right - 2;
    let top = parentRect.top;

    // Flip left if it would overflow right edge
    if (left + rect.width > window.innerWidth - 4) {
      left = parentRect.left - rect.width + 2;
    }
    if (left < 4) left = 4;
    // Clamp vertical
    if (top + rect.height > window.innerHeight - 4) {
      top = window.innerHeight - rect.height - 4;
    }
    if (top < 4) top = 4;

    setPos({ left, top });
  }, [parentRect.left, parentRect.right, parentRect.top, parentRect.bottom]);

  useEffect(() => {
    // Only handle keys when this submenu is the deepest open menu layer
    if (openSubmenuIndex !== null) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        if (actionableIndices.length === 0) return;
        setFocusedIndex((prev) => {
          const curPos = actionableIndices.indexOf(prev);
          const next = curPos < actionableIndices.length - 1 ? curPos + 1 : 0;
          return actionableIndices[next];
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        if (actionableIndices.length === 0) return;
        setFocusedIndex((prev) => {
          const curPos = actionableIndices.indexOf(prev);
          const next = curPos > 0 ? curPos - 1 : actionableIndices.length - 1;
          return actionableIndices[next];
        });
      } else if (e.key === "ArrowRight") {
        const cur = items[focusedIndex];
        if (cur?.submenu && !cur.disabled) {
          e.preventDefault();
          e.stopPropagation();
          setOpenSubmenuIndex(focusedIndex);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        onCloseSelf?.();
      } else if (e.key === "Enter" || e.key === " ") {
        const cur = items[focusedIndex];
        if (cur && !cur.disabled) {
          e.preventDefault();
          e.stopPropagation();
          if (cur.submenu) {
            setOpenSubmenuIndex(focusedIndex);
          } else {
            cur.onClick?.();
          }
        }
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [items, actionableIndices, focusedIndex, openSubmenuIndex, onCloseSelf]);

  return (
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      onMouseEnter={onMouseEnterMenu}
      onMouseLeave={onMouseLeaveMenu}
      style={{
        position: "fixed",
        left: pos.left,
        top: pos.top,
        zIndex: 10001,
      }}
    >
      {items.map((item, i) => (
        <MenuItem
          key={i}
          item={item}
          focused={focusedIndex === i}
          submenuOpen={openSubmenuIndex === i}
          onRequestFocus={() => setFocusedIndex(i)}
          onOpenSubmenu={() => setOpenSubmenuIndex(i)}
          onCloseSubmenu={() => setOpenSubmenuIndex((cur) => (cur === i ? null : cur))}
          onCloseAnySubmenu={() => setOpenSubmenuIndex(null)}
        />
      ))}
    </div>
  );
}

/* ── Single menu item ────────────────────────────────────────────────── */

function MenuItem({
  item,
  focused,
  submenuOpen,
  onRequestFocus,
  onOpenSubmenu,
  onCloseSubmenu,
  onCloseAnySubmenu,
}: {
  item: MenuItemDef;
  focused?: boolean;
  submenuOpen?: boolean;
  onRequestFocus?: () => void;
  onOpenSubmenu?: () => void;
  onCloseSubmenu?: () => void;
  onCloseAnySubmenu?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    return () => {
      clearTimeout(timeoutRef.current);
    };
  }, []);

  if (item.separator) {
    return <div className="ctx-menu-separator" role="separator" />;
  }

  const handleMouseEnter = () => {
    clearTimeout(timeoutRef.current);
    onRequestFocus?.();
    if (item.submenu && !item.disabled) {
      onOpenSubmenu?.();
    } else {
      // Hovering a sibling without a submenu immediately closes any open sibling submenu
      onCloseAnySubmenu?.();
    }
  };

  const handleMouseLeave = () => {
    if (item.submenu) {
      timeoutRef.current = setTimeout(() => {
        onCloseSubmenu?.();
      }, 120);
    }
  };

  return (
    <div
      ref={ref}
      className="ctx-menu-item"
      role="menuitem"
      data-menu-id={item.id}
      aria-disabled={item.disabled || undefined}
      data-focused={focused ? "true" : undefined}
      data-destructive={item.destructive ? "true" : undefined}
      data-disabled={item.disabled ? "true" : undefined}
      title={item.tooltip}
      style={{
        display: "flex",
        alignItems: "center",
        padding: "6px 12px",
        fontSize: 12,
        cursor: item.disabled ? "default" : "pointer",
        color: item.destructive ? "var(--red)" : "var(--text)",
        borderRadius: 4,
        position: "relative",
        gap: 8,
        userSelect: "none",
      }}
      onMouseDown={(e) => {
        // Never steal DOM focus from ProseMirror / CodeMirror / textarea so
        // selections and Chromium's webContents.replaceMisspelling() keep working.
        e.preventDefault();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (item.disabled || item.submenu) return;
        item.onClick?.();
      }}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {item.icon && (
        <span style={{ display: "flex", alignItems: "center", width: 14, height: 14, flexShrink: 0 }}>
          {item.icon}
        </span>
      )}
      <span style={{ flex: 1 }}>{item.label}</span>
      {item.shortcut && (
        <span style={{ marginLeft: "auto", color: "var(--muted)", fontSize: 11, paddingLeft: 16 }}>
          {item.shortcut}
        </span>
      )}
      {item.submenu && (
        <span className="ctx-menu-submenu-arrow" style={{ marginLeft: "auto", fontSize: 11 }}>
          &#x203A;
        </span>
      )}
      {item.submenu && submenuOpen && ref.current && (
        <SubMenu
          items={item.submenu}
          parentRect={ref.current.getBoundingClientRect()}
          onMouseEnterMenu={() => clearTimeout(timeoutRef.current)}
          onMouseLeaveMenu={handleMouseLeave}
          onCloseSelf={onCloseSubmenu}
        />
      )}
    </div>
  );
}

/* ── Mobile bottom-sheet variant ─────────────────────────────────────── */

function isMobilePlatform(): boolean {
  return typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-platform") === "mobile";
}

function MobileMenuItem({ item }: { item: MenuItemDef }) {
  const [expanded, setExpanded] = useState(false);

  if (item.separator) {
    return <div style={{ height: 1, background: "var(--overlay)", margin: "4px 0" }} />;
  }

  return (
    <>
      <button
        role="menuitem"
        data-menu-id={item.id}
        disabled={item.disabled}
        onClick={() => {
          if (item.disabled) return;
          if (item.submenu) { setExpanded((v) => !v); return; }
          item.onClick?.();
        }}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          width: "100%",
          minHeight: 48,
          padding: "12px 18px",
          fontSize: 15,
          textAlign: "left",
          background: "transparent",
          color: item.disabled ? "var(--muted)" : item.destructive ? "var(--red)" : "var(--text)",
          border: "none",
          cursor: "pointer",
        }}
      >
        {item.icon && (
          <span style={{ display: "flex", alignItems: "center", width: 18, flexShrink: 0 }}>{item.icon}</span>
        )}
        <span style={{ flex: 1 }}>{item.label}</span>
        {item.submenu && <span style={{ color: "var(--muted)" }}>{expanded ? "▾" : "▸"}</span>}
      </button>
      {item.submenu && expanded && (
        <div style={{ paddingLeft: 16, borderLeft: "2px solid var(--overlay)", marginLeft: 18 }}>
          {item.submenu.map((sub, i) => <MobileMenuItem key={i} item={sub} />)}
        </div>
      )}
    </>
  );
}

function MobileContextSheet({ items, onClose }: { items: MenuItemDef[]; onClose: () => void }) {
  const wrappedItems = useMemo(() => items.map((item) => wrapClose(item, onClose)), [items, onClose]);
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 9999 }}>
      <div
        style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.45)" }}
        onClick={onClose}
        onTouchEnd={onClose}
      />
      <div
        role="menu"
        style={{
          position: "absolute",
          bottom: 0,
          left: 0,
          right: 0,
          maxHeight: "65vh",
          overflowY: "auto",
          background: "var(--mantle)",
          borderTop: "1px solid var(--overlay)",
          borderRadius: "16px 16px 0 0",
          paddingTop: 6,
          paddingBottom: "max(12px, env(safe-area-inset-bottom))",
        }}
      >
        <div style={{ width: 36, height: 4, borderRadius: 2, background: "var(--overlay)", margin: "4px auto 8px" }} />
        {wrappedItems.map((item, i) => <MobileMenuItem key={i} item={item} />)}
      </div>
    </div>
  );
}

/* ── Root context menu ───────────────────────────────────────────────── */

export default function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const clean = useMemo(() => normalizeMenuItems(items), [items]);
  if (isMobilePlatform()) {
    return <MobileContextSheet items={clean} onClose={onClose} />;
  }
  return <DesktopContextMenu x={x} y={y} items={clean} onClose={onClose} />;
}

function DesktopContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [openSubmenuIndex, setOpenSubmenuIndex] = useState<number | null>(null);

  const wrappedItems = useMemo(() => items.map((item) => wrapClose(item, onClose)), [items, onClose]);
  const actionableIndices = useMemo(
    () =>
      wrappedItems
        .map((item, i) => (item.separator || item.disabled ? -1 : i))
        .filter((i) => i !== -1),
    [wrappedItems],
  );

  // Clamp position before paint so the menu never flickers off-screen
  useLayoutEffect(() => {
    if (!menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    let left = x;
    let top = y;

    if (left + rect.width > window.innerWidth - 4) {
      left = window.innerWidth - rect.width - 4;
    }
    if (top + rect.height > window.innerHeight - 4) {
      top = window.innerHeight - rect.height - 4;
    }
    if (left < 4) left = 4;
    if (top < 4) top = 4;

    setPos({ left, top });
  }, [x, y, items.length]);

  // Reset submenu when items/coordinates change
  useEffect(() => {
    setOpenSubmenuIndex(null);
    setFocusedIndex(-1);
  }, [x, y]);

  // Close on Escape + Arrow Up/Down/Right/Left + Enter keyboard navigation
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      // When a submenu is open, let the deepest open SubMenu handle navigation & activation
      if (openSubmenuIndex !== null) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (actionableIndices.length === 0) return;
        setFocusedIndex((prev) => {
          const curPos = actionableIndices.indexOf(prev);
          const next = curPos < actionableIndices.length - 1 ? curPos + 1 : 0;
          return actionableIndices[next];
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (actionableIndices.length === 0) return;
        setFocusedIndex((prev) => {
          const curPos = actionableIndices.indexOf(prev);
          const next = curPos > 0 ? curPos - 1 : actionableIndices.length - 1;
          return actionableIndices[next];
        });
      } else if (e.key === "ArrowRight") {
        const cur = wrappedItems[focusedIndex];
        if (cur?.submenu && !cur.disabled) {
          e.preventDefault();
          setOpenSubmenuIndex(focusedIndex);
        }
      } else if (e.key === "Enter" || e.key === " ") {
        const cur = wrappedItems[focusedIndex];
        if (cur && !cur.disabled) {
          e.preventDefault();
          if (cur.submenu) {
            setOpenSubmenuIndex(focusedIndex);
          } else {
            cur.onClick?.();
          }
        }
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [onClose, actionableIndices, wrappedItems, focusedIndex, openSubmenuIndex]);

  // Close on click outside
  const handleBackdropMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    },
    [onClose],
  );

  // Right-clicking outside an open menu immediately closes it and opens the
  // menu for whatever element is underneath the pointer (no double right-click).
  const handleBackdropContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      const cx = e.clientX;
      const cy = e.clientY;
      onClose();
      requestAnimationFrame(() => {
        const target = document.elementFromPoint(cx, cy);
        target?.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: cx,
            clientY: cy,
            button: 2,
          }),
        );
      });
    },
    [onClose],
  );

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        cursor: "default",
      }}
      onMouseDown={handleBackdropMouseDown}
      onContextMenu={handleBackdropContextMenu}
    >
      <div
        ref={menuRef}
        className="ctx-menu"
        role="menu"
        style={{
          position: "fixed",
          left: pos.left,
          top: pos.top,
          zIndex: 10000,
        }}
      >
        {wrappedItems.map((item, i) => (
          <MenuItem
            key={i}
            item={item}
            focused={focusedIndex === i}
            submenuOpen={openSubmenuIndex === i}
            onRequestFocus={() => setFocusedIndex(i)}
            onOpenSubmenu={() => setOpenSubmenuIndex(i)}
            onCloseSubmenu={() => setOpenSubmenuIndex((cur) => (cur === i ? null : cur))}
            onCloseAnySubmenu={() => setOpenSubmenuIndex(null)}
          />
        ))}
      </div>
    </div>
  );
}

/** Recursively wrap onClick handlers to call onClose after execution. */
function wrapClose(item: MenuItemDef, onClose: () => void): MenuItemDef {
  if (item.separator) return item;

  const wrapped: MenuItemDef = { ...item };

  if (item.onClick && !item.submenu) {
    const orig = item.onClick;
    wrapped.onClick = () => {
      orig();
      onClose();
    };
  }

  if (item.submenu) {
    wrapped.submenu = item.submenu.map((sub) => wrapClose(sub, onClose));
  }

  return wrapped;
}
