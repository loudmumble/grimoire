import { useMemo, useState } from "react";
import { Table, List, CheckSquare, Square, Download, ArrowUpDown } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { invoke } from "@/lib/bridge";
import { extractNoteMeta } from "@/lib/noteMeta";
import { commitLiveEditorContent } from "@/lib/liveContent";
import {
  updateFrontmatterProperty,
  isSupportedFrontmatterKey,
  escapeCsvCell,
} from "@/lib/frontmatterMutation";
import {
  parseStructuredQuery,
  executeStructuredQuery,
} from "@/lib/structuredQuery";
import { toggleNoteTask } from "@/lib/taskToggle";

const READONLY_COLS = new Set(["title", "note", "file", "path", "folder", "modified", "updated", "created", "words", "wordcount"]);

interface StructuredQueryBlockProps {
  lang: string;
  query: string;
  onOpenNote?: (noteId: string, line?: number) => void;
}

export default function StructuredQueryBlock({
  lang,
  query,
  onOpenNote,
}: StructuredQueryBlockProps) {
  const { vaultPath, notes, noteMeta, navigateToNote } = useStore(
    useShallow((s) => ({
      vaultPath: s.vaultPath,
      notes: s.notes,
      noteMeta: s.noteMeta,
      navigateToNote: s.navigateToNote,
    })),
  );

  const [filterText, setFilterText] = useState("");
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [editingCell, setEditingCell] = useState<{ noteId: string; col: string } | null>(null);
  const [editDraft, setEditDraft] = useState("");

  const result = useMemo(() => {
    const parsed = parseStructuredQuery(lang, query);
    return executeStructuredQuery(parsed, notes, noteMeta);
  }, [lang, query, notes, noteMeta]);

  const displayedRows = useMemo(() => {
    let rows = result.rows;
    const q = filterText.trim().toLowerCase();
    if (q) {
      rows = rows.filter((r) =>
        result.columns.some((c) => (r.values[c] ?? "").toLowerCase().includes(q)),
      );
    }
    if (sortCol) {
      rows = [...rows].sort((a, b) => {
        const av = (a.values[sortCol] ?? "").toLowerCase();
        const bv = (b.values[sortCol] ?? "").toLowerCase();
        return sortAsc ? av.localeCompare(bv) : bv.localeCompare(av);
      });
    }
    return rows;
  }, [result.rows, result.columns, filterText, sortCol, sortAsc]);

  const handleOpen = (noteId: string, line?: number) => {
    if (onOpenNote) onOpenNote(noteId, line);
    else navigateToNote(noteId, line);
  };

  const handleToggleSort = (col: string) => {
    if (sortCol === col) setSortAsc((v) => !v);
    else {
      setSortCol(col);
      setSortAsc(true);
    }
  };

  const handleStartEdit = (noteId: string, col: string, currentVal: string) => {
    if (READONLY_COLS.has(col.toLowerCase()) || !isSupportedFrontmatterKey(col)) return;
    setEditingCell({ noteId, col });
    setEditDraft(currentVal === "—" ? "" : currentVal);
  };

  const handleCommitEdit = async () => {
    const startVaultPath = vaultPath;
    if (!editingCell || !startVaultPath) {
      setEditingCell(null);
      return;
    }
    const { noteId, col } = editingCell;
    const targetNote = notes.find((n) => n.id === noteId);
    setEditingCell(null);
    if (!targetNote || !isSupportedFrontmatterKey(col)) return;

    try {
      const curState = useStore.getState();
      let raw: string;
      // Use live editor/store text if the note has unsaved changes so body edits are never lost
      if (curState.vaultPath === startVaultPath && (curState.unsavedNoteIds.has(noteId) || curState.noteContent.has(noteId))) {
        commitLiveEditorContent(noteId);
        raw = useStore.getState().noteContent.get(noteId) ?? targetNote.content;
      } else {
        raw = await invoke<string>("read_file", { vault: startVaultPath, path: targetNote.path });
      }

      const updated = updateFrontmatterProperty(raw, col, editDraft);
      if (updated !== raw) {
        await invoke("write_file", { vault: startVaultPath, path: targetNote.path, content: updated });
        // Guard against vault switch during async read/write
        if (useStore.getState().vaultPath !== startVaultPath) return;
        const meta = extractNoteMeta(updated);
        useStore.setState((st) => {
          if (st.vaultPath !== startVaultPath) return st;
          const nextContent = new Map(st.noteContent);
          if (nextContent.has(noteId)) nextContent.set(noteId, updated);
          const nextMeta = new Map(st.noteMeta);
          nextMeta.set(noteId, meta);
          const nextUnsaved = new Set(st.unsavedNoteIds);
          nextUnsaved.delete(noteId);
          return { noteContent: nextContent, noteMeta: nextMeta, unsavedNoteIds: nextUnsaved };
        });
        useStore.getState().bumpExternalVersion(noteId);
      }
    } catch (err) {
      console.warn("[StructuredQueryBlock] inline frontmatter edit failed:", err);
    }
  };

  const handleExportCsv = () => {
    const header = result.columns.map(escapeCsvCell).join(",");
    const body = displayedRows.map((row) =>
      result.columns.map((c) => escapeCsvCell(row.values[c] ?? "")).join(","),
    );
    const csv = [header, ...body].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "grimoire-table.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const Icon =
    result.kind === "table" ? Table : result.kind === "tasks" ? CheckSquare : List;

  return (
    <div
      style={{
        margin: "12px 0",
        border: "1px solid var(--overlay)",
        borderRadius: 8,
        background: "var(--surface)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 12px",
          borderBottom: "1px solid var(--overlay)",
          background: "var(--mantle)",
          fontSize: 11,
          color: "var(--muted)",
          fontWeight: 600,
        }}
      >
        <Icon size={12} color="var(--mauve)" />
        <span style={{ textTransform: "uppercase", letterSpacing: "0.04em" }}>
          {result.kind}
        </span>
        {result.kind === "table" && result.rows.length > 0 && (
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter rows…"
            style={{
              marginLeft: 8,
              padding: "2px 7px",
              fontSize: 11,
              borderRadius: 4,
              border: "1px solid var(--overlay)",
              background: "var(--base)",
              color: "var(--text)",
              width: 140,
            }}
          />
        )}
        <span style={{ marginLeft: "auto", fontWeight: 400 }}>
          {result.kind === "table" ? displayedRows.length : result.totalMatched} result{(result.kind === "table" ? displayedRows.length : result.totalMatched) === 1 ? "" : "s"}
        </span>
        {result.kind === "table" && displayedRows.length > 0 && (
          <button
            type="button"
            onClick={handleExportCsv}
            title="Export table as CSV"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "2px 6px",
              fontSize: 10,
              borderRadius: 4,
              border: "1px solid var(--overlay)",
              background: "var(--base)",
              color: "var(--muted)",
              cursor: "pointer",
            }}
          >
            <Download size={10} /> CSV
          </button>
        )}
      </div>

      {result.kind === "table" && (
        <div style={{ overflowX: "auto" }}>
          {displayedRows.length === 0 ? (
            <div style={{ padding: "12px 14px", fontSize: 12, color: "var(--muted)" }}>
              No matching notes.
            </div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--overlay)", textAlign: "left" }}>
                  {result.columns.map((col) => (
                    <th
                      key={col}
                      onClick={() => handleToggleSort(col)}
                      style={{
                        padding: "7px 12px",
                        color: sortCol === col ? "var(--mauve)" : "var(--muted)",
                        fontWeight: 600,
                        fontSize: 11,
                        textTransform: "capitalize",
                        cursor: "pointer",
                        userSelect: "none",
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {col}
                        <ArrowUpDown size={10} opacity={sortCol === col ? 1 : 0.45} />
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {displayedRows.map((row) => (
                  <tr
                    key={row.noteId}
                    style={{
                      borderBottom: "1px solid var(--overlay)",
                    }}
                  >
                    {result.columns.map((col, idx) => {
                      const isEditable =
                        idx > 0 &&
                        !READONLY_COLS.has(col.toLowerCase()) &&
                        isSupportedFrontmatterKey(col) &&
                        Boolean(vaultPath);
                      const isEditing = editingCell?.noteId === row.noteId && editingCell?.col === col;
                      const val = row.values[col] || "—";
                      return (
                        <td
                          key={col}
                          onClick={idx === 0 ? () => handleOpen(row.noteId) : undefined}
                          onDoubleClick={isEditable ? () => handleStartEdit(row.noteId, col, val) : undefined}
                          title={idx === 0 ? "Open note" : isEditable ? "Double-click to edit property" : undefined}
                          style={{
                            padding: "7px 12px",
                            color: idx === 0 ? "var(--blue)" : "var(--text)",
                            fontWeight: idx === 0 ? 500 : 400,
                            cursor: idx === 0 ? "pointer" : isEditable ? "text" : "default",
                          }}
                        >
                          {isEditing ? (
                            <input
                              autoFocus
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              onBlur={() => void handleCommitEdit()}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") void handleCommitEdit();
                                if (e.key === "Escape") setEditingCell(null);
                              }}
                              style={{
                                width: "100%",
                                padding: "2px 6px",
                                fontSize: 12,
                                borderRadius: 4,
                                border: "1px solid var(--mauve)",
                                background: "var(--base)",
                                color: "var(--text)",
                              }}
                            />
                          ) : (
                            val
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {result.kind === "list" && (
        <ul style={{ listStyle: "none", margin: 0, padding: "6px 0" }}>
          {result.rows.length === 0 ? (
            <li style={{ padding: "8px 14px", fontSize: 12, color: "var(--muted)" }}>
              No matching notes.
            </li>
          ) : (
            result.rows.map((row) => (
              <li key={row.noteId}>
                <button
                  onClick={() => handleOpen(row.noteId)}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    padding: "6px 14px",
                    background: "transparent",
                    border: "none",
                    cursor: "pointer",
                    fontSize: 13,
                    color: "var(--blue)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <span>{row.title}</span>
                  <span style={{ fontSize: 11, color: "var(--muted)" }}>{row.path}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}

      {result.kind === "tasks" && (
        <ul style={{ listStyle: "none", margin: 0, padding: "6px 0" }}>
          {result.tasks.length === 0 ? (
            <li style={{ padding: "8px 14px", fontSize: 12, color: "var(--muted)" }}>
              No matching tasks.
            </li>
          ) : (
            result.tasks.map((task, idx) => (
              <li
                key={`${task.noteId}:${task.line}:${idx}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "6px 14px",
                }}
              >
                <button
                  type="button"
                  title={task.done ? "Mark incomplete" : "Mark complete"}
                  aria-label={task.done ? `Mark "${task.text}" incomplete` : `Mark "${task.text}" complete`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleNoteTask(task.noteId, {
                      line: task.line + 1,
                      expectedText: task.text,
                      expectedDone: task.done,
                    });
                  }}
                  style={{
                    background: "transparent",
                    border: "none",
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    padding: 2,
                    flexShrink: 0,
                  }}
                >
                  {task.done ? (
                    <CheckSquare size={14} color="var(--green)" />
                  ) : (
                    <Square size={14} color="var(--muted)" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => handleOpen(task.noteId, task.line)}
                  style={{
                    flex: 1,
                    textAlign: "left",
                    padding: 0,
                    background: "transparent",
                    border: "none",
                    cursor: "pointer",
                    fontSize: 13,
                    color: task.done ? "var(--muted)" : "var(--text)",
                    textDecoration: task.done ? "line-through" : "none",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{task.text}</span>
                  <span style={{ fontSize: 11, color: "var(--muted)", flexShrink: 0 }}>
                    {task.noteTitle}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
