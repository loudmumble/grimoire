/**
 * Bottom sheet for right sidebar panels on mobile.
 * Slides up from bottom, max 65% viewport height.
 * Supports drag-to-dismiss and backdrop tap to close.
 */

import React, { useRef, useState, useCallback, useEffect } from "react";
import { X } from "lucide-react";

interface MobileBottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
}

export default function MobileBottomSheet({ open, onClose, title, children }: MobileBottomSheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const [translateY, setTranslateY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (open) setTranslateY(0);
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
    const dy = t.clientY - touchStart.current.y;
    // Only allow dragging down (to dismiss)
    if (dy > 0) {
      setTranslateY(dy);
    }
  }, []);

  const onTouchEnd = useCallback(() => {
    draggingRef.current = false;
    setDragging(false);
    touchStart.current = null;
    if (translateY > 100) {
      onClose();
      return; // component will unmount — skip further state updates
    }
    setTranslateY(0);
  }, [translateY, onClose]);

  if (!open) return null;

  const maxHeight = Math.min(window.innerHeight * 0.65, 500);

  return (
    <div style={overlayStyle}>
      {/* Backdrop */}
      <div style={backdropStyle} onClick={onClose} />
      {/* Sheet */}
      <div
        ref={sheetRef}
        style={{
          ...sheetStyle,
          maxHeight,
          transform: `translateY(${translateY}px)`,
          transition: dragging ? "none" : "transform 0.25s ease-out",
        }}
      >
        {/* Drag handle */}
        <div
          style={handleAreaStyle}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          <div style={handleBarStyle} />
          {title && <div style={titleStyle}>{title}</div>}
          <button
            onClick={onClose}
            aria-label="Close panel"
            style={{
              position: "absolute",
              top: 8,
              right: 8,
              width: 36,
              height: 36,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              borderRadius: "50%",
              border: "none",
              background: "var(--overlay)",
              color: "var(--subtext)",
              cursor: "pointer",
            }}
          >
            <X size={18} />
          </button>
        </div>
        {/* Content */}
        <div style={contentStyle}>
          {children}
        </div>
      </div>
    </div>
  );
}

const overlayStyle: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 200,
  display: "flex",
  flexDirection: "column",
  justifyContent: "flex-end",
};

const backdropStyle: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  background: "rgba(0, 0, 0, 0.4)",
};

const sheetStyle: React.CSSProperties = {
  position: "relative",
  background: "var(--mantle)",
  borderTop: "1px solid var(--overlay)",
  borderRadius: "16px 16px 0 0",
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
  zIndex: 1,
};

const handleAreaStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  padding: "12px 16px 8px",
  cursor: "grab",
  flexShrink: 0,
};

const handleBarStyle: React.CSSProperties = {
  width: 36,
  height: 4,
  borderRadius: 2,
  background: "var(--overlay)",
  marginBottom: 8,
};

const titleStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: "var(--text)",
  width: "100%",
  textAlign: "center",
};

const contentStyle: React.CSSProperties = {
  flex: 1,
  overflowY: "auto",
  WebkitOverflowScrolling: "touch",
  // Clear the system navigation bar at the bottom of the sheet.
  paddingBottom: "env(safe-area-inset-bottom, 0px)",
};
