import { useCallback, useMemo } from "react";
import { getCurrentWindow } from "@/lib/bridge";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";

export default function TitleBar() {
  const { notes, activeTabId, activeNoteId } = useStore(useShallow((s) => ({
    notes: s.notes,
    activeTabId: s.activeTabId,
    activeNoteId: s.activeNoteId,
  })));
  const effectiveNoteId = activeTabId ?? activeNoteId;
  const activeNote = useMemo(() => notes.find((n) => n.id === effectiveNoteId) ?? null, [notes, effectiveNoteId]);

  const appWindow = useMemo(() => getCurrentWindow(), []);

  const handleMinimize = useCallback(() => {
    appWindow.minimize();
  }, [appWindow]);

  const handleMaximize = useCallback(() => {
    appWindow.toggleMaximize();
  }, [appWindow]);

  const handleClose = useCallback(() => {
    appWindow.close();
  }, [appWindow]);

  return (
    <div className="grimoire-titlebar grimoire-drag-region" style={barStyle}>
      {/* Left: app icon + label */}
      <div className="grimoire-drag-region" style={leftStyle}>
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          style={{ flexShrink: 0 }}
        >
          <rect width="16" height="16" rx="3" fill="var(--mauve)" fillOpacity="0.2" />
          <path d="M4 4h8v2H4zM4 7h5v2H4zM4 10h7v2H4z" fill="var(--mauve)" />
        </svg>
        <span className="grimoire-drag-region" style={appLabelStyle}>Grimoire</span>
      </div>

      {/* Center: note title */}
      <div className="grimoire-drag-region" style={centerStyle}>
        <span className="grimoire-drag-region" style={titleStyle}>
          {activeNote?.title ?? ""}
        </span>
      </div>

      {/* Right: window controls — NOT in drag region so clicks reach buttons on Hyprland/Wayland */}
      <div style={controlsStyle}>
        <button className="titlebar-control" style={controlBtnStyle} onPointerDown={(e) => e.stopPropagation()} onClick={handleMinimize} title="Minimize">
          <svg width="10" height="10" viewBox="0 0 10 10" style={{ pointerEvents: "none" }}>
            <rect y="4" width="10" height="1.5" rx="0.5" fill="currentColor" />
          </svg>
        </button>
        <button className="titlebar-control" style={controlBtnStyle} onPointerDown={(e) => e.stopPropagation()} onClick={handleMaximize} title="Maximize">
          <svg width="10" height="10" viewBox="0 0 10 10" style={{ pointerEvents: "none" }}>
            <rect x="1" y="1" width="8" height="8" rx="1" stroke="currentColor" strokeWidth="1.3" fill="none" />
          </svg>
        </button>
        <button className="titlebar-control titlebar-close" style={controlBtnStyle} onPointerDown={(e) => e.stopPropagation()} onClick={handleClose} title="Close">
          <svg width="10" height="10" viewBox="0 0 10 10" style={{ pointerEvents: "none" }}>
            <path d="M1 1l8 8M9 1l-8 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}

const barStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  height: 28,
  flexShrink: 0,
  background: "var(--crust)",
  borderBottom: "1px solid var(--overlay)",
  userSelect: "none",
  WebkitUserSelect: "none",
  padding: "0 4px",
};

const leftStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  paddingLeft: 8,
  flexShrink: 0,
};

const appLabelStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: "var(--subtext0)",
  letterSpacing: "0.02em",
};

const centerStyle: React.CSSProperties = {
  flex: 1,
  display: "flex",
  justifyContent: "center",
  alignItems: "center",
  overflow: "hidden",
  minWidth: 0,
};

const titleStyle: React.CSSProperties = {
  fontSize: 11,
  color: "var(--subtext)",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  maxWidth: 300,
};

const controlsStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexShrink: 0,
  gap: 0,
};

const controlBtnStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "var(--subtext0)",
  cursor: "pointer",
  background: "transparent",
  border: "none",
  borderRadius: 0,
  transition: "background 0.1s, color 0.1s",
};
