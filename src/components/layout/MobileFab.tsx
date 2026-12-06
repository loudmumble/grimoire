/**
 * Floating action button for mobile — one-tap note creation plus quick
 * access to the keyboard-only features (command palette) that have no other
 * touch affordance. Sits above the MobileNavBar, respects safe areas.
 */
import { useState } from "react";
import { Plus, CalendarDays, Terminal, X } from "lucide-react";

interface MobileFabProps {
  onNewNote: () => void;
  onNewDailyNote: () => void;
  onCommandPalette: () => void;
}

const NAVBAR_CLEARANCE = 72; // 56px navbar + breathing room

export default function MobileFab({ onNewNote, onNewDailyNote, onCommandPalette }: MobileFabProps) {
  const [open, setOpen] = useState(false);

  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <>
      {open && (
        <div
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 140 }}
          onClick={() => setOpen(false)}
        />
      )}

      {open && (
        <div
          style={{
            position: "fixed",
            right: 16,
            bottom: `calc(${NAVBAR_CLEARANCE + 64}px + env(safe-area-inset-bottom))`,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 10,
            zIndex: 150,
          }}
        >
          <button
            onClick={run(onCommandPalette)}
            style={fabActionStyle}
            aria-label="Command palette"
            data-fab-action="command-palette"
          >
            <Terminal size={18} /> Command Palette
          </button>
          <button
            onClick={run(onNewDailyNote)}
            style={fabActionStyle}
            aria-label="New daily note"
            data-fab-action="daily-note"
          >
            <CalendarDays size={18} /> Daily Note
          </button>
          <button
            onClick={run(onNewNote)}
            style={fabActionStyle}
            aria-label="New note"
            data-fab-action="new-note"
          >
            <Plus size={18} /> New Note
          </button>
        </div>
      )}

      <button
        onClick={() => setOpen((v) => !v)}
        aria-label={open ? "Close quick actions" : "Quick actions"}
        style={{
          position: "fixed",
          right: 16,
          bottom: `calc(${NAVBAR_CLEARANCE}px + env(safe-area-inset-bottom))`,
          width: 56,
          height: 56,
          borderRadius: "50%",
          background: "var(--accent, var(--mauve))",
          color: "var(--bg)",
          border: "none",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          boxShadow: "0 4px 16px rgba(0,0,0,0.35)",
          cursor: "pointer",
          zIndex: 150,
        }}
      >
        {open ? <X size={26} /> : <Plus size={26} />}
      </button>
    </>
  );
}

const fabActionStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  minHeight: 44,
  padding: "10px 18px",
  borderRadius: 22,
  background: "var(--surface)",
  color: "var(--text)",
  border: "1px solid var(--overlay)",
  fontSize: 14,
  fontWeight: 500,
  cursor: "pointer",
  boxShadow: "0 2px 10px rgba(0,0,0,0.3)",
};
