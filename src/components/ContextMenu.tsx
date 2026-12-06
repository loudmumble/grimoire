import React, { useEffect, useRef, useState, useCallback } from "react";

export interface MenuItemDef {
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  onClick?: () => void;
  disabled?: boolean;
  destructive?: boolean;
  separator?: boolean;
  submenu?: MenuItemDef[];
  tooltip?: string;
}

export interface ContextMenuProps {
  x: number;
  y: number;
  items: MenuItemDef[];
  onClose: () => void;
}

/* ── Submenu (recursive) ─────────────────────────────────────────────── */

function SubMenu({ items, parentRect }: { items: MenuItemDef[]; parentRect: DOMRect }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useEffect(() => {
    if (!ref.current) return;
    const el = ref.current;
    const rect = el.getBoundingClientRect();
    let left = parentRect.right + 2;
    let top = parentRect.top;

    // Flip left if it would overflow right edge
    if (left + rect.width > window.innerWidth) {
      left = parentRect.left - rect.width - 2;
    }
    if (left < 4) left = 4;
    // Clamp vertical
    if (top + rect.height > window.innerHeight) {
      top = window.innerHeight - rect.height - 4;
    }
    if (top < 4) top = 4;

    setPos({ left, top });
  }, [parentRect]);

  return (
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      style={{
        position: "fixed",
        left: pos.left,
        top: pos.top,
        zIndex: 10001,
      }}
    >
      {items.map((item, i) => (
        <MenuItem key={i} item={item} />
      ))}
    </div>
  );
}

/* ── Single menu item ────────────────────────────────────────────────── */

function MenuItem({ item, focused, onRequestFocus }: { item: MenuItemDef; focused?: boolean; onRequestFocus?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>();

  // Auto-focus this element when it becomes the focused item
  useEffect(() => {
    if (focused && ref.current) {
      ref.current.focus();
    }
  }, [focused]);

  // Clear pending submenu-close timeout on unmount
  useEffect(() => {
    return () => { clearTimeout(timeoutRef.current); };
  }, []);

  if (item.separator) {
    return <div className="ctx-menu-separator" role="separator" />;
  }

  const handleMouseEnter = () => {
    onRequestFocus?.();
    if (item.submenu) {
      clearTimeout(timeoutRef.current);
      setSubmenuOpen(true);
    }
  };

  const handleMouseLeave = () => {
    if (item.submenu) {
      timeoutRef.current = setTimeout(() => setSubmenuOpen(false), 150);
    }
  };

  return (
    <div
      ref={ref}
      className="ctx-menu-item"
      role="menuitem"
      aria-disabled={item.disabled || undefined}
      tabIndex={item.disabled ? -1 : 0}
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
      onClick={() => {
        if (item.disabled || item.submenu) return;
        item.onClick?.();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (!item.disabled && !item.submenu) {
            item.onClick?.();
          }
        }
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
        <SubMenu items={item.submenu} parentRect={ref.current.getBoundingClientRect()} />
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
  const wrappedItems = items.map((item) => wrapClose(item, onClose));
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
  if (isMobilePlatform()) {
    return <MobileContextSheet items={items} onClose={onClose} />;
  }
  return <DesktopContextMenu x={x} y={y} items={items} onClose={onClose} />;
}

function DesktopContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [focusedIndex, setFocusedIndex] = useState(-1);

  // Compute actionable (non-separator) item indices for keyboard navigation
  const wrappedItems: MenuItemDef[] = items.map((item) => wrapClose(item, onClose));
  const actionableIndices = wrappedItems
    .map((item, i) => (item.separator || item.disabled ? -1 : i))
    .filter((i) => i !== -1);

  // Reposition if overflowing viewport
  useEffect(() => {
    if (!menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    let left = x;
    let top = y;

    if (left + rect.width > window.innerWidth) {
      left = window.innerWidth - rect.width - 4;
    }
    if (top + rect.height > window.innerHeight) {
      top = window.innerHeight - rect.height - 4;
    }
    if (left < 4) left = 4;
    if (top < 4) top = 4;

    setPos({ left, top });
  }, [x, y]);

  // Auto-focus first actionable item on open
  const firstActionable = actionableIndices[0] ?? 0;
  useEffect(() => {
    setFocusedIndex(firstActionable);
  }, [firstActionable]);

  // Close on Escape + Arrow Up/Down keyboard navigation
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusedIndex((prev) => {
          const curPos = actionableIndices.indexOf(prev);
          const next = curPos < actionableIndices.length - 1 ? curPos + 1 : 0;
          return actionableIndices[next];
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusedIndex((prev) => {
          const curPos = actionableIndices.indexOf(prev);
          const next = curPos > 0 ? curPos - 1 : actionableIndices.length - 1;
          return actionableIndices[next];
        });
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose, actionableIndices]);

  // Close on click outside
  const handleBackdropClick = useCallback(
    (e: React.MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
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
      onMouseDown={handleBackdropClick}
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
            onRequestFocus={() => setFocusedIndex(i)}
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
