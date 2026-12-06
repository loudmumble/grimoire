/**
 * Slide-from-left drawer for the sidebar on mobile.
 * Supports swipe-to-close gesture and backdrop tap to close.
 */

import React, { useRef, useEffect, useCallback, useState } from "react";
import { BookOpen, ChevronsUpDown } from "lucide-react";

interface MobileDrawerProps {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  /** Current vault name, shown in a tappable header that switches vaults. */
  vaultName?: string;
  /** Opens the vault switcher (the desktop bottom-left vault title is hidden on mobile). */
  onSwitchVault?: () => void;
}

export default function MobileDrawer({ open, onClose, children, vaultName, onSwitchVault }: MobileDrawerProps) {
  const drawerRef = useRef<HTMLDivElement>(null);
  const [translateX, setTranslateX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  // Reset position when opened/closed
  useEffect(() => {
    if (open) setTranslateX(0);
  }, [open]);

  const onTouchStart = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    touchStart.current = { x: t.clientX, y: t.clientY };
    draggingRef.current = true;
    setDragging(true);
  }, []);

  const onTouchMove = useCallback((e: React.TouchEvent) => {
    if (!touchStart.current || !draggingRef.current) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStart.current.x;
    // Only allow dragging left (to close)
    if (dx < 0) {
      setTranslateX(dx);
    }
  }, []);

  const onTouchEnd = useCallback(() => {
    draggingRef.current = false;
    setDragging(false);
    touchStart.current = null;
    if (translateX < -80) {
      onClose();
      return; // component will unmount — skip further state updates
    }
    setTranslateX(0);
  }, [translateX, onClose]);

  if (!open) return null;

  // ~86% of the viewport (capped for tablets). The previous 320px cap left the
  // drawer at ~60% width on higher-resolution phones.
  const drawerWidth = Math.round(Math.min(480, window.innerWidth * 0.86));

  return (
    <div style={overlayStyle}>
      {/* Backdrop */}
      <div
        style={{
          ...backdropStyle,
          opacity: dragging ? Math.max(0, 1 + translateX / drawerWidth) : 1,
        }}
        onClick={onClose}
      />
      {/* Drawer panel */}
      <div
        ref={drawerRef}
        style={{
          ...drawerStyle,
          width: drawerWidth,
          transform: `translateX(${translateX}px)`,
          transition: dragging ? "none" : "transform 0.25s ease-out",
        }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        {onSwitchVault && (
          <button style={vaultHeaderStyle} onClick={onSwitchVault} title="Switch vault">
            <BookOpen size={16} color="var(--mauve)" style={{ flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600, fontSize: 14, color: "var(--text)" }}>
              {vaultName || "Open a vault"}
            </span>
            <ChevronsUpDown size={14} color="var(--subtle)" style={{ flexShrink: 0 }} />
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

const overlayStyle: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 200,
  display: "flex",
};

const backdropStyle: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  background: "rgba(0, 0, 0, 0.5)",
  transition: "opacity 0.25s",
};

const drawerStyle: React.CSSProperties = {
  position: "relative",
  height: "100%",
  background: "var(--mantle)",
  borderRight: "1px solid var(--overlay)",
  overflow: "hidden",
  display: "flex",
  flexDirection: "column",
  zIndex: 1,
  // Clear the system navigation bar so the file tree's last rows stay tappable.
  paddingBottom: "env(safe-area-inset-bottom, 0px)",
};

const vaultHeaderStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  padding: "12px 14px",
  paddingTop: "calc(12px + env(safe-area-inset-top, 0px))",
  background: "var(--crust, var(--mantle))",
  border: "none",
  borderBottom: "1px solid var(--overlay)",
  cursor: "pointer",
  textAlign: "left",
  flexShrink: 0,
};
