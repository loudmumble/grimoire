import { useMemo, useState, useCallback, useRef, useEffect, type DragEvent, type MouseEvent } from "react";
import { X, ArrowRight } from "lucide-react";
import { useStore, Note } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { writeNote } from "@/lib/vault";
import { getLiveNoteContent, applyNoteContentChange, useNoteMeta } from "@/lib/liveContent";
import ContextMenu, { type MenuItemDef } from "@/components/ContextMenu";

type KanbanColumn = "inbox" | "todo" | "in-progress" | "review" | "done";

const COLUMNS: { id: KanbanColumn; label: string; color: string }[] = [
  { id: "inbox",       label: "Inbox",       color: "var(--muted)"    },
  { id: "todo",        label: "Todo",         color: "var(--lavender)" },
  { id: "in-progress", label: "In Progress",  color: "var(--blue)"     },
  { id: "review",      label: "Review",       color: "var(--peach)"    },
  { id: "done",        label: "Done",         color: "var(--green)"    },
];

function statusToColumn(status: string | null | undefined): KanbanColumn {
  if (!status) return "inbox";
  const raw = status.trim().toLowerCase().replace(/['"]/g, "");
  if (raw === "todo" || raw === "backlog") return "todo";
  if (raw === "in-progress" || raw === "in progress" || raw === "wip") return "in-progress";
  if (raw === "review" || raw === "in-review") return "review";
  if (raw === "done" || raw === "complete" || raw === "completed") return "done";
  return "inbox";
}

function getFrontmatterStatus(content: string): KanbanColumn {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return "inbox";
  const statusLine = m[1].match(/^status:[ \t]*(.*)$/m);
  return statusToColumn(statusLine?.[1]);
}

function updateNoteStatus(content: string, newStatus: string): string {
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/);
  if (fmMatch) {
    const fm = fmMatch[1];
    const nl = content.includes("\r\n") ? "\r\n" : "\n";
    if (/^status:[ \t]*.*$/m.test(fm)) {
      const newFm = fm.replace(/^status:[ \t]*.*$/m, () => `status: ${newStatus}`);
      return content.replace(fmMatch[0], () => `---${nl}${newFm}${nl}---`);
    }
    return content.replace(fmMatch[0], () => `---${nl}${fm}${nl}status: ${newStatus}${nl}---`);
  }
  return `---\nstatus: ${newStatus}\n---\n\n${content}`;
}

interface NoteCardProps {
  note: Note;
  /** Body text without frontmatter, from vault metadata (notes[].content is "" for unloaded notes). */
  snippetSource: string;
  onOpen: () => void;
  onContextMenu: (e: MouseEvent<HTMLButtonElement>) => void;
}

function NoteCard({ note, snippetSource, onOpen, onContextMenu }: NoteCardProps) {
  const [isDragging, setIsDragging] = useState(false);
  const tags = note.tags.slice(0, 3);
  const snippet = snippetSource
    .replace(/(^|\s)#+\s*/g, "$1")
    .trim()
    .slice(0, 80);

  const handleDragStart = useCallback((e: DragEvent<HTMLButtonElement>) => {
    e.dataTransfer.setData("text/plain", note.id);
    e.dataTransfer.effectAllowed = "move";
    setIsDragging(true);
  }, [note.id]);

  const handleDragEnd = useCallback(() => {
    setIsDragging(false);
  }, []);

  return (
    <button
      draggable
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onContextMenu={onContextMenu}
      title={note.title}
      style={{
        display: "flex", flexDirection: "column", gap: 6, width: "100%",
        background: "var(--surface)", border: "1px solid var(--overlay)",
        borderRadius: 8, padding: "10px 12px", textAlign: "left", cursor: "grab",
        marginBottom: 8, boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
        opacity: isDragging ? 0.5 : 1,
        transform: isDragging ? "rotate(2deg) scale(0.97)" : "none",
        transition: "opacity 0.15s, transform 0.15s",
      }}
      onClick={onOpen}
    >
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)",
        overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {note.title}
      </div>
      {snippet && (
        <div style={{ fontSize: 10, color: "var(--muted)", lineHeight: 1.5,
          display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
          {snippet}
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", marginTop: 2 }}>
        <span style={{ fontSize: 9, color: "var(--muted)" }}>{note.wordCount}w</span>
        {tags.map(t => (
          <span key={t} style={{ fontSize: 9, color: "var(--mauve)", background: "var(--overlay)",
            padding: "1px 5px", borderRadius: 8 }}>{t}</span>
        ))}
      </div>
    </button>
  );
}

export default function KanbanView() {
  const { notes, vaultPath, setKanbanViewOpen, openNoteRespectingSetting } = useStore(useShallow((s) => ({ notes: s.notes, vaultPath: s.vaultPath, setKanbanViewOpen: s.setKanbanViewOpen, openNoteRespectingSetting: s.openNoteRespectingSetting })));
  const [search, setSearch] = useState("");
  const [dragOverColumn, setDragOverColumn] = useState<KanbanColumn | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; noteId: string } | null>(null);
  const colRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const toastTimerRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => clearTimeout(toastTimerRef.current), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !ctxMenu) {
        e.preventDefault();
        setKanbanViewOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ctxMenu, setKanbanViewOpen]);

  // Status, snippet and search come from vault metadata: notes[].content is ""
  // for every note not created this session, which put every card in Inbox (P1-1).
  const noteMeta = useNoteMeta();
  const columns = useMemo(() => {
    const q = search.toLowerCase();
    const mdNotes = notes.filter((n) => n.path.toLowerCase().endsWith(".md"));
    const filtered = search
      ? mdNotes.filter(n => n.title.toLowerCase().includes(q) ||
          (noteMeta.get(n.id)?.snippet ?? "").toLowerCase().includes(q))
      : mdNotes;

    const map = new Map<KanbanColumn, Note[]>(COLUMNS.map(c => [c.id, []]));
    for (const note of filtered) {
      const col = statusToColumn(noteMeta.get(note.id)?.status);
      map.get(col)!.push(note);
    }
    return map;
  }, [notes, noteMeta, search]);

  const moveNoteToColumn = useCallback(async (noteId: string, targetColumn: KanbanColumn) => {
    const note = notes.find(n => n.id === noteId);
    if (!note || !vaultPath || !note.path.toLowerCase().endsWith(".md")) return;

    // Read the note's REAL text (in-memory edits, else disk). notes[].content is
    // "" for any note loaded from disk; rewriting from it replaced the whole
    // file with a bare frontmatter block (P0-1). If the text can't be read, do
    // not write anything.
    let content: string;
    try {
      content = await getLiveNoteContent(vaultPath, note);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("Kanban: could not read note, status not changed:", msg);
      clearTimeout(toastTimerRef.current);
      setToast(`Couldn't read "${note.title}" \u2014 status not changed`);
      toastTimerRef.current = setTimeout(() => setToast(null), 3000);
      return;
    }

    const currentColumn = getFrontmatterStatus(content);
    if (currentColumn === targetColumn) {
      // Card was on a stale column (metadata older than the file); resync it.
      useStore.getState().setNoteMetaFromContent(noteId, content);
      return;
    }

    const newContent = updateNoteStatus(content, targetColumn);

    try {
      await writeNote(vaultPath, note.path, newContent);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("Failed to persist status change:", msg);
      clearTimeout(toastTimerRef.current);
      setToast(`Couldn't save "${note.title}": ${msg}`);
      toastTimerRef.current = setTimeout(() => setToast(null), 4000);
      return;
    }
    applyNoteContentChange(noteId, newContent);
    useStore.getState().markSaved(noteId);

    const targetLabel = COLUMNS.find(c => c.id === targetColumn)?.label ?? targetColumn;
    clearTimeout(toastTimerRef.current);
    setToast(`Moved "${note.title}" to ${targetLabel}`);
    toastTimerRef.current = setTimeout(() => setToast(null), 2000);
  }, [notes, vaultPath]);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>, colId: KanbanColumn) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverColumn(colId);
  }, []);

  const handleDragEnter = useCallback((e: DragEvent<HTMLDivElement>, colId: KanbanColumn) => {
    e.preventDefault();
    setDragOverColumn(colId);
  }, []);

  const handleDragLeave = useCallback((e: DragEvent<HTMLDivElement>, colId: KanbanColumn) => {
    const colEl = colRefs.current.get(colId);
    if (colEl && !colEl.contains(e.relatedTarget as Node)) {
      setDragOverColumn(null);
    }
  }, []);

  const handleDrop = useCallback((e: DragEvent<HTMLDivElement>, targetColumn: KanbanColumn) => {
    e.preventDefault();
    setDragOverColumn(null);
    const noteId = e.dataTransfer.getData("text/plain");
    if (noteId) {
      void moveNoteToColumn(noteId, targetColumn);
    }
  }, [moveNoteToColumn]);

  const handleCardContextMenu = useCallback((e: MouseEvent<HTMLButtonElement>, noteId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY, noteId });
  }, []);

  const contextMenuItems: MenuItemDef[] = useMemo(() => {
    if (!ctxMenu) return [];
    const note = notes.find(n => n.id === ctxMenu.noteId);
    if (!note) return [];
    const currentColumn = statusToColumn(noteMeta.get(note.id)?.status);
    return [
      {
        label: "Move to",
        icon: <ArrowRight size={14} />,
        submenu: COLUMNS.filter(c => c.id !== currentColumn).map(col => ({
          label: col.label,
          onClick: () => void moveNoteToColumn(ctxMenu.noteId, col.id),
        })),
      },
    ];
  }, [ctxMenu, notes, noteMeta, moveNoteToColumn]);

  function openNote(id: string) {
    openNoteRespectingSetting(id);
    setKanbanViewOpen(false);
  }

  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 900,
      background: "var(--bg)", display: "flex", flexDirection: "column",
    }}>
      {/* Header */}
      <div style={{
        display: "flex", alignItems: "center", gap: 12,
        padding: "12px 20px", borderBottom: "1px solid var(--overlay)",
        background: "var(--surface)", flexShrink: 0,
      }}>
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>Kanban Board</span>
        <input
          style={{ flex: 1, maxWidth: 280, background: "var(--overlay)", color: "var(--text)",
            border: "1px solid var(--overlay)", borderRadius: 6, padding: "4px 10px", fontSize: 12 }}
          placeholder="Filter notes..."
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <span style={{ fontSize: 11, color: "var(--muted)", marginLeft: "auto" }}>
          Drag cards between columns or right-click to move
        </span>
        <button
          style={{ display: "flex", alignItems: "center", color: "var(--muted)", cursor: "pointer",
            padding: 4, borderRadius: 6, marginLeft: 8 }}
          onClick={() => setKanbanViewOpen(false)}
          title="Close Kanban"
        >
          <X size={16} />
        </button>
      </div>

      {/* Board */}
      <div style={{
        flex: 1, display: "flex", gap: 0, overflowX: "auto", overflowY: "hidden",
        padding: "16px 20px",
      }}>
        {COLUMNS.map(col => {
          const cards = columns.get(col.id) ?? [];
          const isDropTarget = dragOverColumn === col.id;
          return (
            <div
              key={col.id}
              ref={el => { colRefs.current.set(col.id, el); }}
              onDragOver={e => handleDragOver(e, col.id)}
              onDragEnter={e => handleDragEnter(e, col.id)}
              onDragLeave={e => handleDragLeave(e, col.id)}
              onDrop={e => handleDrop(e, col.id)}
              style={{
                display: "flex", flexDirection: "column", minWidth: 220, maxWidth: 260, flexShrink: 0,
                marginRight: 12,
                borderRadius: 10,
                border: isDropTarget ? "2px dashed var(--mauve)" : "2px solid transparent",
                background: isDropTarget ? "rgba(var(--accent-rgb), 0.06)" : "transparent",
                padding: 4,
                transition: "border-color 0.15s, background 0.15s",
              }}
            >
              {/* Column header */}
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10, padding: "0 4px" }}>
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: col.color, flexShrink: 0 }} />
                <span style={{ fontSize: 11, fontWeight: 700, color: "var(--subtext)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
                  {col.label}
                </span>
                <span style={{ fontSize: 10, color: "var(--muted)", background: "var(--overlay)",
                  padding: "1px 6px", borderRadius: 10, marginLeft: "auto" }}>
                  {cards.length}
                </span>
              </div>
              {/* Cards */}
              <div style={{ flex: 1, overflowY: "auto", paddingRight: 4 }}>
                {cards.map(note => (
                  <NoteCard
                    key={note.id}
                    note={note}
                    snippetSource={noteMeta.get(note.id)?.snippet ?? ""}
                    onOpen={() => openNote(note.id)}
                    onContextMenu={e => handleCardContextMenu(e, note.id)}
                  />
                ))}
                {cards.length === 0 && (
                  <div style={{ fontSize: 11, color: isDropTarget ? "var(--mauve)" : "var(--muted)", textAlign: "center",
                    padding: "20px 12px", border: "1px dashed var(--overlay)", borderRadius: 8,
                    transition: "color 0.15s" }}>
                    {isDropTarget ? "Drop here" : "No notes"}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Toast notification */}
      {toast && (
        <div style={{
          position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)",
          background: "var(--surface)", color: "var(--text)", border: "1px solid var(--overlay)",
          borderRadius: 8, padding: "8px 16px", fontSize: 12, boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
          zIndex: 1000, whiteSpace: "nowrap",
        }}>
          {toast}
        </div>
      )}

      {/* Context menu */}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={contextMenuItems}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
}
