import { useMemo } from "react";
import { Star, Calendar, Shuffle, Plus } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { computeNoteHealth, HEALTH_COLORS } from "@/lib/noteHealth";
import { useNoteMeta } from "@/lib/liveContent";

interface HomeDashboardProps {
  onNewNote: () => void;
  onNewDailyNote: () => void;
  onRandomNote: () => void;
}

export default function HomeDashboard({ onNewNote, onNewDailyNote, onRandomNote }: HomeDashboardProps) {
  const { notes, starredNoteIds, openNoteRespectingSetting, vaultName, showNoteHealth } = useStore(useShallow((s) => ({ notes: s.notes, starredNoteIds: s.starredNoteIds, openNoteRespectingSetting: s.openNoteRespectingSetting, vaultName: s.vaultName, showNoteHealth: s.showNoteHealth })));

  const noteMeta = useNoteMeta();
  const stats = useMemo(() => {
    const totalWords = notes.reduce((s, n) => s + n.wordCount, 0);
    const allTags = new Set(notes.flatMap(n => [...n.tags, ...(noteMeta.get(n.id)?.tags ?? [])]));
    // Incomplete tasks across the whole vault, from the metadata scan (P1-1).
    const incomplete = notes.reduce((s, n) => s + (noteMeta.get(n.id)?.tasks.filter(t => !t.done).length ?? 0), 0);
    return { totalWords, totalTags: allTags.size, incomplete };
  }, [notes, noteMeta]);

  const recent = useMemo(() =>
    [...notes].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8),
    [notes]);

  const starred = useMemo(() =>
    notes.filter(n => starredNoteIds.includes(n.id)).slice(0, 6),
    [notes, starredNoteIds]);

  const today = new Date();
  const dateStr = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-${String(today.getDate()).padStart(2,"0")}`;
  const todayNote = notes.find(n => n.path === `daily/${dateStr}.md`);

  return (
    <div style={{ flex: 1, overflowY: "auto", padding: "32px 40px", maxWidth: 760, margin: "0 auto", width: "100%" }}>
      {/* Header */}
      <div style={{ marginBottom: 28 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: "var(--text)", marginBottom: 4 }}>{vaultName}</h1>
        <p style={{ fontSize: 12, color: "var(--muted)" }}>{dateStr}</p>
      </div>

      {/* Quick actions */}
      <div style={{ display: "flex", gap: 8, marginBottom: 28, flexWrap: "wrap" }}>
        {[
          { label: "New Note", icon: <Plus size={13} />, action: onNewNote, accent: "var(--mauve)" },
          { label: "Daily Note", icon: <Calendar size={13} />, action: onNewDailyNote, accent: todayNote ? "var(--green)" : "var(--blue)" },
          { label: "Random Note", icon: <Shuffle size={13} />, action: onRandomNote, accent: "var(--peach)" },
        ].map(({ label, icon, action, accent }) => (
          <button key={label} onClick={action}
            style={{ display: "flex", alignItems: "center", gap: 6, padding: "7px 14px",
              borderRadius: 8, background: "var(--overlay)", color: "var(--subtext)",
              fontSize: 12, fontWeight: 500, cursor: "pointer", border: `1px solid ${accent}22` }}>
            <span style={{ color: accent }}>{icon}</span>{label}
          </button>
        ))}
      </div>

      {/* Stat cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, marginBottom: 28 }}>
        {[
          { label: "Notes", value: notes.length, icon: "📝", color: "mauve" },
          { label: "Words", value: stats.totalWords.toLocaleString(), icon: "✍️", color: "blue" },
          { label: "Tags", value: stats.totalTags, icon: "🏷️", color: "teal" },
          { label: "Open Tasks", value: stats.incomplete, icon: "☑️", color: stats.incomplete > 0 ? "peach" : "green" },
        ].map(({ label, value, icon, color }) => (
          <div key={label} style={{ background: "var(--surface)", border: "1px solid var(--overlay)",
            borderRadius: 8, padding: "12px 14px", textAlign: "center" }}>
            <div style={{ fontSize: 18, marginBottom: 4 }}>{icon}</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: `var(--${color})` }}>{value}</div>
            <div style={{ fontSize: 10, color: "var(--muted)", marginTop: 2 }}>{label}</div>
          </div>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: starred.length > 0 ? "1fr 1fr" : "1fr", gap: 20 }}>
        {/* Recent notes */}
        <div>
          <h2 style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: "0.1em",
            textTransform: "uppercase", marginBottom: 10 }}>Recent</h2>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {recent.length === 0 && (
              <p style={{ fontSize: 12, color: "var(--muted)", padding: "8px 10px" }}>Create your first note to get started.</p>
            )}
            {recent.map(note => {
              const h = computeNoteHealth(note, noteMeta.get(note.id));
              return (
                <button key={note.id}
                  title={note.title}
                  style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px",
                    borderRadius: 6, background: "var(--surface)", border: "1px solid var(--overlay)",
                    textAlign: "left", cursor: "pointer", width: "100%" }}
                  onClick={() => openNoteRespectingSetting(note.id)}>
                  {showNoteHealth && <span style={{ width: 6, height: 6, borderRadius: "50%", background: HEALTH_COLORS[h.level], flexShrink: 0 }} />}
                  <span style={{ flex: 1, fontSize: 12, color: "var(--text)", overflow: "hidden",
                    textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{note.title}</span>
                  <span style={{ fontSize: 10, color: "var(--muted)", flexShrink: 0 }}>
                    {new Date(note.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Starred notes */}
        {starred.length > 0 && (
          <div>
            <h2 style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: "0.1em",
              textTransform: "uppercase", marginBottom: 10 }}>Starred</h2>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {starred.map(note => (
                <button key={note.id}
                  title={note.title}
                  style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px",
                    borderRadius: 6, background: "var(--surface)", border: "1px solid var(--overlay)",
                    textAlign: "left", cursor: "pointer", width: "100%" }}
                  onClick={() => openNoteRespectingSetting(note.id)}>
                  <Star size={11} color="var(--yellow)" style={{ flexShrink: 0 }} />
                  <span style={{ flex: 1, fontSize: 12, color: "var(--text)", overflow: "hidden",
                    textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{note.title}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
