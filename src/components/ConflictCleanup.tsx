import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { readNote, deleteNoteFile } from "@/lib/vault";
import { X, Trash2, Eye, RefreshCw, ShieldCheck, AlertTriangle, FileQuestion } from "lucide-react";

// A conflict sidecar looks like "<stem>.conflict-<device>-<stamp><ext>" (Grimoire)
// or "<stem>.conflict-local-<unixmillis><ext>" (Grip server). Match either.
const CONFLICT_MARK = ".conflict-";

type Status = "identical" | "subset" | "empty" | "differs" | "orphaned";

interface Entry {
  path: string;          // sidecar relative path
  name: string;          // sidecar filename
  parentPath: string;    // reconstructed original note path
  parentExists: boolean;
  status: Status;
  size: number;
  selected: boolean;
}

// Reverse of buildConflictPath: strip the ".conflict-<infix>" segment, keeping
// the original extension, to recover the note the sidecar came from.
function parentOf(path: string): string {
  const ci = path.lastIndexOf(CONFLICT_MARK);
  if (ci < 0) return path;
  const head = path.slice(0, ci);
  const rest = path.slice(ci + CONFLICT_MARK.length); // "<infix>" or "<infix><ext>"
  const dot = rest.indexOf(".");
  const ext = dot >= 0 ? rest.slice(dot) : "";
  return head + ext;
}

const SAFE: Status[] = ["identical", "subset", "empty"];

const STATUS_META: Record<Status, { label: string; safe: boolean; color: string; icon: React.ReactNode }> = {
  identical: { label: "Resolved — identical to note", safe: true, color: "var(--green)", icon: <ShieldCheck size={13} /> },
  subset: { label: "Resolved — note already contains this", safe: true, color: "var(--green)", icon: <ShieldCheck size={13} /> },
  empty: { label: "Empty", safe: true, color: "var(--green)", icon: <ShieldCheck size={13} /> },
  differs: { label: "Differs — review before deleting", safe: false, color: "var(--yellow, #e5c07b)", icon: <AlertTriangle size={13} /> },
  orphaned: { label: "Original note is gone — review", safe: false, color: "var(--peach, #d19a66)", icon: <FileQuestion size={13} /> },
};

export default function ConflictCleanup({ onClose }: { onClose: () => void }) {
  const { vaultPath, notes, deleteNote, openNoteRespectingSetting } = useStore(
    useShallow((s) => ({
      vaultPath: s.vaultPath,
      notes: s.notes,
      deleteNote: s.deleteNote,
      openNoteRespectingSetting: s.openNoteRespectingSetting,
    }))
  );

  const [entries, setEntries] = useState<Entry[]>([]);
  const [scanning, setScanning] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const conflictNotes = useMemo(
    () => notes.filter((n) => n.path.includes(CONFLICT_MARK)),
    [notes]
  );

  const scan = useCallback(async () => {
    if (!vaultPath) return;
    setScanning(true);
    setResult(null);
    const byPath = new Map(notes.map((n) => [n.path, n]));
    const out: Entry[] = [];
    for (const c of conflictNotes) {
      const parentPath = parentOf(c.path);
      const parent = byPath.get(parentPath);
      let status: Status;
      try {
        const sidecar = (await readNote(vaultPath, c.path)).trim();
        if (sidecar.length === 0) {
          status = "empty";
        } else if (!parent) {
          status = "orphaned";
        } else {
          const parentContent = (await readNote(vaultPath, parent.path)).trim();
          if (parentContent === sidecar) status = "identical";
          else if (parentContent.includes(sidecar)) status = "subset";
          else status = "differs";
        }
      } catch {
        status = "differs"; // unreadable — be conservative, make the user review
      }
      out.push({
        path: c.path,
        name: c.path.split("/").pop() ?? c.path,
        parentPath,
        parentExists: !!parent,
        status,
        size: c.size ?? 0,
        selected: SAFE.includes(status),
      });
    }
    out.sort((a, b) => Number(SAFE.includes(b.status)) - Number(SAFE.includes(a.status)) || a.path.localeCompare(b.path));
    setEntries(out);
    setScanning(false);
  }, [vaultPath, notes, conflictNotes]);

  useEffect(() => { void scan(); }, [scan]);

  const selectedCount = entries.filter((e) => e.selected).length;
  const safeCount = entries.filter((e) => STATUS_META[e.status].safe).length;

  const toggle = (path: string) =>
    setEntries((es) => es.map((e) => (e.path === path ? { ...e, selected: !e.selected } : e)));
  const selectSafe = () =>
    setEntries((es) => es.map((e) => ({ ...e, selected: STATUS_META[e.status].safe })));
  const clearSel = () => setEntries((es) => es.map((e) => ({ ...e, selected: false })));

  const deleteSelected = async () => {
    if (!vaultPath || selectedCount === 0) return;
    setBusy(true);
    const targets = entries.filter((e) => e.selected);
    const deletedPaths = new Set<string>();
    for (const e of targets) {
      try {
        await deleteNoteFile(vaultPath, e.path);
        deleteNote(e.path);
        deletedPaths.add(e.path);
      } catch (err) {
        console.error(`Failed to delete conflict file ${e.path}:`, err);
      }
    }
    setEntries((es) => es.filter((e) => !deletedPaths.has(e.path)));
    setBusy(false);
    const failed = targets.length - deletedPaths.size;
    setResult(
      failed > 0
        ? `Removed ${deletedPaths.size} file${deletedPaths.size === 1 ? "" : "s"} (${failed} failed).`
        : `Removed ${deletedPaths.size} conflict file${deletedPaths.size === 1 ? "" : "s"}.`,
    );
  };

  const preview = (path: string) => { openNoteRespectingSetting(path); onClose(); };

  return (
    <div style={overlay} onClick={onClose}>
      <div style={box} onClick={(e) => e.stopPropagation()}>
        <div style={header}>
          <div style={{ fontWeight: 700, fontSize: 14 }}>Clean Up Conflict Files</div>
          <button onClick={onClose} style={iconBtn} title="Close"><X size={16} /></button>
        </div>

        <div style={{ fontSize: 11, color: "var(--muted)", padding: "0 14px 8px" }}>
          Sidecars Grimoire kept to avoid losing data. <b style={{ color: "var(--green)" }}>Resolved</b> ones are safe to
          remove (the note already contains them); <b style={{ color: "var(--peach, #d19a66)" }}>review</b> ones may hold
          unique edits — open them first.
        </div>

        <div style={{ padding: "0 14px 8px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button style={btn} onClick={selectSafe} disabled={busy || safeCount === 0}>Select resolved ({safeCount})</button>
          <button style={btn} onClick={clearSel} disabled={busy || selectedCount === 0}>Clear</button>
          <button style={btn} onClick={() => void scan()} disabled={busy || scanning}><RefreshCw size={12} /> Rescan</button>
          <div style={{ flex: 1 }} />
          {result && <span style={{ fontSize: 11, color: "var(--green)" }}>{result}</span>}
        </div>

        <div style={list}>
          {scanning ? (
            <div style={empty}>Scanning…</div>
          ) : entries.length === 0 ? (
            <div style={empty}>No conflict files found. 🎉</div>
          ) : (
            entries.map((e) => {
              const m = STATUS_META[e.status];
              return (
                <div key={e.path} style={row}>
                  <input type="checkbox" checked={e.selected} onChange={() => toggle(e.path)} disabled={busy} style={{ accentColor: "var(--mauve)", cursor: "pointer" }} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 12, color: "var(--text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{e.name}</div>
                    <div style={{ fontSize: 10, color: m.color, display: "flex", alignItems: "center", gap: 4 }}>{m.icon} {m.label}</div>
                    {e.parentExists && <div style={{ fontSize: 10, color: "var(--muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>↳ {e.parentPath}</div>}
                  </div>
                  <button style={iconBtn} title="Open this version" onClick={() => preview(e.path)}><Eye size={14} /></button>
                </div>
              );
            })
          )}
        </div>

        <div style={footer}>
          <span style={{ fontSize: 11, color: "var(--muted)" }}>{entries.length} file{entries.length === 1 ? "" : "s"}</span>
          <button style={{ ...dangerBtn, opacity: selectedCount === 0 || busy ? 0.5 : 1 }} onClick={deleteSelected} disabled={selectedCount === 0 || busy}>
            <Trash2 size={13} /> Delete selected ({selectedCount})
          </button>
        </div>
      </div>
    </div>
  );
}

const overlay: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 200 };
const box: React.CSSProperties = { width: "min(620px, 92vw)", maxHeight: "80vh", display: "flex", flexDirection: "column", background: "var(--surface)", border: "1px solid var(--overlay)", borderRadius: 10, boxShadow: "0 12px 40px rgba(0,0,0,0.4)", overflow: "hidden" };
const header: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 14px 8px" };
const list: React.CSSProperties = { overflowY: "auto", flex: 1, borderTop: "1px solid var(--overlay)", borderBottom: "1px solid var(--overlay)" };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: "8px 14px", borderBottom: "1px solid var(--overlay)" };
const footer: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px" };
const empty: React.CSSProperties = { padding: 30, textAlign: "center", color: "var(--muted)", fontSize: 12 };
const iconBtn: React.CSSProperties = { background: "transparent", border: "none", color: "var(--muted)", cursor: "pointer", display: "flex", alignItems: "center", padding: 4, borderRadius: 4 };
const btn: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, fontSize: 11, padding: "4px 8px", borderRadius: 5, background: "var(--overlay)", color: "var(--text)", border: "none", cursor: "pointer" };
const dangerBtn: React.CSSProperties = { display: "flex", alignItems: "center", gap: 5, fontSize: 12, fontWeight: 600, padding: "6px 12px", borderRadius: 6, background: "var(--red)", color: "white", border: "none", cursor: "pointer" };
