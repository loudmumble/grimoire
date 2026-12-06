/**
 * VersionHistory — per-note git time-travel modal.
 *
 * Lists every committed version of a note (git_file_log), shows the diff a
 * version introduced (git_commit_file_diff), and lets the user restore the
 * note to any past version (git_show_file → write back through the normal
 * content path + editor remount).
 *
 * Usage:
 *   import { openVersionHistory } from "@/components/ui/VersionHistory";
 *   openVersionHistory({ note, vaultPath });
 */
import React, { useState, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { History, RotateCcw, X, GitCommit } from "lucide-react";
import { invoke } from "@/lib/bridge";
import { writeNote } from "@/lib/vault";
import { useStore, type Note } from "@/store";
import { appConfirm } from "@/components/ui/AppDialog";

interface FileCommit {
  hash: string;
  author: string;
  email: string;
  timestamp: number;
  message: string;
}

export interface VersionHistoryOptions {
  note: Note;
  vaultPath: string;
}

type Request = { options: VersionHistoryOptions; resolve: () => void };

let pushRequest: (req: Request) => void = () => {
  console.warn("VersionHistory not mounted");
};

export function openVersionHistory(options: VersionHistoryOptions): Promise<void> {
  return new Promise((resolve) => pushRequest({ options, resolve }));
}

export default function VersionHistoryHost() {
  const [queue, setQueue] = useState<Request[]>([]);
  const current = queue[0] ?? null;

  useEffect(() => {
    pushRequest = (req) => setQueue((q) => [...q, req]);
    return () => {
      pushRequest = () => {
        /* component unmounted — no-op fallback */
      };
    };
  }, []);

  const dismiss = useCallback(() => {
    setQueue((q) => {
      q[0]?.resolve();
      return q.slice(1);
    });
  }, []);

  if (!current) return null;
  return <VersionHistoryModal options={current.options} onClose={dismiss} />;
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function VersionHistoryModal({ options, onClose }: { options: VersionHistoryOptions; onClose: () => void }) {
  const { note, vaultPath } = options;
  const [commits, setCommits] = useState<FileCommit[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState<string>("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the note's commit history.
  useEffect(() => {
    let cancelled = false;
    invoke<FileCommit[]>("git_file_log", { vault: vaultPath, filePath: note.path, maxCount: 50 })
      .then((list) => {
        if (cancelled) return;
        setCommits(list);
        if (list.length > 0) setSelected(list[0].hash);
      })
      .catch((e) => {
        if (!cancelled) { setCommits([]); setError(String(e)); }
      });
    return () => { cancelled = true; };
  }, [vaultPath, note.path]);

  // Load the diff for the selected commit.
  useEffect(() => {
    if (!selected) { setDiff(""); return; }
    let cancelled = false;
    setDiffLoading(true);
    invoke<string>("git_commit_file_diff", { vault: vaultPath, filePath: note.path, commit: selected })
      .then((d) => { if (!cancelled) setDiff(d || "(no changes in this commit)"); })
      .catch(() => { if (!cancelled) setDiff("(failed to load diff)"); })
      .finally(() => { if (!cancelled) setDiffLoading(false); });
    return () => { cancelled = true; };
  }, [selected, vaultPath, note.path]);

  // Escape closes.
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape" && !restoring) onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose, restoring]);

  const handleRestore = useCallback(async (commit: FileCommit) => {
    const ok = await appConfirm(
      `Restore "${note.title}" to the version from ${formatDate(commit.timestamp)}?\n\n` +
      `Your current content will be replaced. This is itself an editable change — you can restore a different version or undo afterwards.`
    );
    if (!ok) return;
    setRestoring(true);
    setError(null);
    try {
      const content = await invoke<string>("git_show_file", {
        vault: vaultPath, filePath: note.path, commit: commit.hash,
      });
      const s = useStore.getState();
      // Flush any debounced edit, then hard-set the buffer to the restored
      // content so a pending autosave can't write the old text back (C4).
      s.flushPendingContent();
      s.forceSetNoteContent(note.id, content);
      s.updateNote(note.id, { content });
      await writeNote(vaultPath, note.path, content);
      s.markSaved(note.id);
      // Remount the active editor so it parses the restored content.
      s.bumpExternalVersion(note.id);
      onClose();
    } catch (e) {
      setError(`Restore failed: ${String(e)}`);
      setRestoring(false);
    }
  }, [note, vaultPath, onClose]);

  const selectedCommit = commits?.find((c) => c.hash === selected) ?? null;

  return createPortal(
    <div style={backdropStyle} onMouseDown={() => { if (!restoring) onClose(); }}>
      <div style={modalStyle} onMouseDown={(e) => e.stopPropagation()}>
        <div style={headerStyle}>
          <History size={16} />
          <span style={{ fontWeight: 600, flex: 1 }}>Version History — {note.title}</span>
          <button
            type="button"
            style={iconBtnStyle}
            disabled={restoring}
            onClick={() => { if (!restoring) onClose(); }}
            title="Close (Esc)"
          >
            <X size={16} />
          </button>
        </div>

        {error && <div style={errorStyle}>{error}</div>}

        <div style={bodyStyle}>
          {/* Commit list */}
          <div style={listStyle}>
            {commits === null && <div style={mutedStyle}>Loading history…</div>}
            {commits !== null && commits.length === 0 && (
              <div style={mutedStyle}>
                No version history. This note hasn’t been committed to git yet — use the
                git panel to commit a snapshot, then versions will appear here.
              </div>
            )}
            {commits?.map((c) => (
              <button
                key={c.hash}
                style={{ ...commitItemStyle, background: c.hash === selected ? "var(--overlay)" : "transparent" }}
                onClick={() => setSelected(c.hash)}
              >
                <GitCommit size={13} style={{ flexShrink: 0, marginTop: 2, opacity: 0.6 }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={commitMsgStyle}>{c.message || "(no message)"}</span>
                  <span style={commitMetaStyle}>{formatDate(c.timestamp)} · {c.hash.slice(0, 7)}</span>
                </span>
              </button>
            ))}
          </div>

          {/* Diff + restore */}
          <div style={diffPaneStyle}>
            {selectedCommit ? (
              <>
                <div style={diffHeaderStyle}>
                  <span style={{ flex: 1, fontSize: 11, color: "var(--muted)" }}>
                    Changes in {selectedCommit.hash.slice(0, 7)} · {selectedCommit.author}
                  </span>
                  <button
                    style={restoreBtnStyle}
                    disabled={restoring}
                    onClick={() => handleRestore(selectedCommit)}
                  >
                    <RotateCcw size={13} /> {restoring ? "Restoring…" : "Restore this version"}
                  </button>
                </div>
                <pre style={diffBodyStyle}>
                  {diffLoading ? "Loading diff…" : <DiffView diff={diff} />}
                </pre>
              </>
            ) : (
              <div style={{ ...mutedStyle, padding: 24 }}>Select a version to see what changed.</div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function DiffView({ diff }: { diff: string }) {
  return (
    <>
      {diff.split("\n").map((line, i) => {
        let color = "var(--text)";
        if (line.startsWith("+") && !line.startsWith("+++")) color = "var(--green)";
        else if (line.startsWith("-") && !line.startsWith("---")) color = "var(--red)";
        else if (line.startsWith("@@")) color = "var(--blue)";
        else if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("+++") || line.startsWith("---")) color = "var(--muted)";
        return <div key={i} style={{ color, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{line || " "}</div>;
      })}
    </>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────────
const backdropStyle: React.CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)",
  display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000,
};
const modalStyle: React.CSSProperties = {
  width: "min(900px, 92vw)", height: "min(620px, 86vh)",
  background: "var(--surface)", border: "1px solid var(--overlay)", borderRadius: 10,
  display: "flex", flexDirection: "column", boxShadow: "0 12px 40px rgba(0,0,0,0.5)", overflow: "hidden",
};
const headerStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 8, padding: "12px 14px",
  borderBottom: "1px solid var(--overlay)", color: "var(--text)",
};
const bodyStyle: React.CSSProperties = { flex: 1, display: "flex", minHeight: 0 };
const listStyle: React.CSSProperties = {
  width: 300, borderRight: "1px solid var(--overlay)", overflowY: "auto", padding: 6, flexShrink: 0,
};
const commitItemStyle: React.CSSProperties = {
  display: "flex", gap: 8, width: "100%", textAlign: "left", padding: "8px 10px",
  border: "none", borderRadius: 6, cursor: "pointer", color: "var(--text)", marginBottom: 2,
};
const commitMsgStyle: React.CSSProperties = {
  display: "block", fontSize: 12.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
};
const commitMetaStyle: React.CSSProperties = { display: "block", fontSize: 10.5, color: "var(--muted)", marginTop: 2 };
const diffPaneStyle: React.CSSProperties = { flex: 1, display: "flex", flexDirection: "column", minWidth: 0 };
const diffHeaderStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderBottom: "1px solid var(--overlay)",
};
const diffBodyStyle: React.CSSProperties = {
  flex: 1, margin: 0, padding: 12, overflow: "auto", fontSize: 11.5, lineHeight: 1.5,
  fontFamily: '"JetBrains Mono", "Fira Code", monospace',
};
const restoreBtnStyle: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 10px", fontSize: 11.5, fontWeight: 600,
  background: "var(--blue)", color: "var(--base, #1e1e2e)", border: "none", borderRadius: 6, cursor: "pointer",
};
const iconBtnStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", justifyContent: "center", width: 26, height: 26,
  borderRadius: 4, border: "none", background: "transparent", color: "var(--muted)", cursor: "pointer",
};
const mutedStyle: React.CSSProperties = { color: "var(--muted)", fontSize: 12, padding: 12, lineHeight: 1.5 };
const errorStyle: React.CSSProperties = {
  background: "rgba(243,139,168,0.15)", color: "var(--red)", padding: "8px 14px", fontSize: 12,
};
