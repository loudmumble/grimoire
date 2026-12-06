import React, { useState, useCallback } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { GrimoirePlugin } from "@/lib/plugins";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { writeNote } from "@/lib/vault";

// ─── Calendar view component ──────────────────────────────────────────────────

function CalendarView() {
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth()); // 0-indexed

  const { notes, vaultPath, addNote, openNoteRespectingSetting } = useStore(useShallow((s) => ({ notes: s.notes, vaultPath: s.vaultPath, addNote: s.addNote, openNoteRespectingSetting: s.openNoteRespectingSetting })));

  // Which dates have daily notes (format: daily/YYYY-MM-DD.md)
  const dailyDates = new Set(
    notes
      .filter((n) => n.path.startsWith("daily/"))
      .map((n) => n.path.replace("daily/", "").replace(".md", ""))
  );

  const monthName = new Date(year, month, 1).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });

  // Build calendar grid
  const firstDay = new Date(year, month, 1).getDay(); // 0=Sun
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [
    ...Array(firstDay).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  // Pad to complete last row
  while (cells.length % 7 !== 0) cells.push(null);

  function fmt(d: number) {
    const mm = String(month + 1).padStart(2, "0");
    const dd = String(d).padStart(2, "0");
    return `${year}-${mm}-${dd}`;
  }

  const openOrCreateDay = useCallback(
    async (day: number) => {
      if (!vaultPath) return;
      const dateStr = fmt(day);
      const path = `daily/${dateStr}.md`;
      const existing = notes.find((n) => n.path === path);
      if (existing) {
        openNoteRespectingSetting(existing.id);
        return;
      }
      const content = `# ${dateStr}\n\n## Journal\n\n## Tasks\n\n## Notes\n\n`;
      const now = Date.now();
      const note = {
        id: path,
        title: dateStr,
        content,
        path,
        tags: ["daily"],
        createdAt: now,
        updatedAt: now,
        wordCount: content.trim().split(/\s+/).filter(Boolean).length,
      };
      addNote(note);
      await writeNote(vaultPath, path, content);
      openNoteRespectingSetting(path);
    },
    [vaultPath, notes, addNote, openNoteRespectingSetting, month, year] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  return (
    <div style={{ padding: "10px", userSelect: "none" }}>
      {/* Month header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
        <button
          style={navBtn}
          onClick={() => {
            if (month === 0) { setMonth(11); setYear(y => y - 1); }
            else setMonth(m => m - 1);
          }}
        >
          <ChevronLeft size={13} />
        </button>
        <span style={{ fontSize: 11, fontWeight: 600, color: "var(--text)" }}>{monthName}</span>
        <button
          style={navBtn}
          onClick={() => {
            if (month === 11) { setMonth(0); setYear(y => y + 1); }
            else setMonth(m => m + 1);
          }}
        >
          <ChevronRight size={13} />
        </button>
      </div>

      {/* Day-of-week header */}
      <div style={gridStyle}>
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
          <span key={d} style={{ fontSize: 9, color: "var(--muted)", textAlign: "center", fontWeight: 600 }}>
            {d}
          </span>
        ))}
      </div>

      {/* Days grid */}
      <div style={gridStyle}>
        {cells.map((day, i) => {
          if (!day) return <span key={`e${i}`} />;
          const dateStr = fmt(day);
          const hasNote = dailyDates.has(dateStr);
          const isToday = dateStr === todayStr;

          return (
            <button
              key={dateStr}
              title={hasNote ? `Open ${dateStr}` : `Create daily note for ${dateStr}`}
              style={{
                ...dayBtn,
                color: isToday ? "var(--bg)" : hasNote ? "var(--lavender)" : "var(--subtext)",
                background: isToday
                  ? "var(--mauve)"
                  : hasNote
                  ? "rgba(180,190,254,0.12)"
                  : "transparent",
                fontWeight: isToday || hasNote ? 600 : 400,
                border: hasNote && !isToday ? "1px solid rgba(180,190,254,0.2)" : "1px solid transparent",
              }}
              onClick={() => openOrCreateDay(day)}
            >
              {day}
              {hasNote && !isToday && (
                <span style={{ position: "absolute", bottom: 2, left: "50%", transform: "translateX(-50%)", width: 3, height: 3, borderRadius: "50%", background: "var(--lavender)" }} />
              )}
            </button>
          );
        })}
      </div>

      {/* Stats */}
      <div style={{ marginTop: 10, padding: "6px 0", borderTop: "1px solid var(--overlay)" }}>
        <span style={{ fontSize: 9, color: "var(--muted)" }}>
          {dailyDates.size} daily notes total
        </span>
      </div>
    </div>
  );
}

const gridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(7, 1fr)",
  gap: 2,
  marginBottom: 2,
};

const navBtn: React.CSSProperties = {
  display: "flex", alignItems: "center", color: "var(--muted)", cursor: "pointer",
  padding: 2, borderRadius: 4, background: "transparent",
};

const dayBtn: React.CSSProperties = {
  position: "relative",
  fontSize: 10,
  borderRadius: 4,
  cursor: "pointer",
  padding: "3px 0",
  textAlign: "center",
};

// ─── Plugin definition ────────────────────────────────────────────────────────

export const calendarPlugin: GrimoirePlugin = {
  id: "calendar",
  name: "Calendar",
  version: "1.0.0",
  onLoad(api) {
    api.registerView("panel", "Calendar", () => React.createElement(CalendarView));
    api.registerCommand(
      "open",
      "Open Calendar",
      () => useStore.getState().setActivePluginViewId("calendar:panel"),
      "Ctrl+Shift+C"
    );
    api.registerCommand(
      "today",
      "Open Today's Note",
      () => {
        const today = new Date();
        const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
        const notes = useStore.getState().notes;
        const existing = notes.find((n) => n.path === `daily/${dateStr}.md`);
        if (existing) useStore.getState().openNoteRespectingSetting(existing.id);
      }
    );
  },
};
