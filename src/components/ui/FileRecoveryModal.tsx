import { useEffect, useState, useCallback } from "react";
import { X, History, Trash2, RotateCcw, FileText } from "lucide-react";
import { invoke } from "@/lib/bridge";
import { useStore } from "@/store";
import { appConfirm } from "@/components/ui/AppDialog";

interface SnapshotEntry {
  id: string;
  timestamp: number;
  size: number;
}

interface TrashEntry {
  id: string;
  originalPath: string;
  deletedAt: number;
  size: number;
}

interface FileRecoveryModalProps {
  open: boolean;
  onClose: () => void;
  onRestoredNote?: (relPath: string, content: string) => void;
  onRestoredTrash?: (restoredPath: string) => void;
}

export default function FileRecoveryModal({
  open,
  onClose,
  onRestoredNote,
  onRestoredTrash,
}: FileRecoveryModalProps) {
  const vaultPath = useStore((s) => s.vaultPath);
  const activeNoteId = useStore((s) => s.activeTabId ?? s.activeNoteId);
  const activeNote = useStore((s) => s.notes.find((n) => n.id === activeNoteId));

  const [tab, setTab] = useState<"snapshots" | "trash">("snapshots");
  const [snapshots, setSnapshots] = useState<SnapshotEntry[]>([]);
  const [trash, setTrash] = useState<TrashEntry[]>([]);
  const [selectedSnap, setSelectedSnap] = useState<string | null>(null);
  const [preview, setPreview] = useState<string>("");
  const [status, setStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadData = useCallback(async (preserveStatus = false) => {
    if (!vaultPath) return;
    setLoading(true);
    if (!preserveStatus) setStatus(null);
    try {
      if (activeNote) {
        const list = await invoke<SnapshotEntry[]>("history:list", {
          vault: vaultPath,
          path: activeNote.path,
        });
        setSnapshots(Array.isArray(list) ? list : []);
      } else {
        setSnapshots([]);
      }
      const trashList = await invoke<TrashEntry[]>("trash:list", { vault: vaultPath });
      setTrash(Array.isArray(trashList) ? trashList : []);
    } catch (err) {
      setStatus(`Failed to load recovery data: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [vaultPath, activeNote]);

  useEffect(() => {
    if (open) {
      setSelectedSnap(null);
      setPreview("");
      void loadData(false);
    }
  }, [open, loadData]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSelectSnapshot = async (id: string) => {
    if (!vaultPath || !activeNote) return;
    setSelectedSnap(id);
    try {
      const text = await invoke<string>("history:read", {
        vault: vaultPath,
        path: activeNote.path,
        snapshotId: id,
      });
      setPreview(text);
    } catch (err) {
      setPreview(`Error reading snapshot: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRestoreSnapshot = async () => {
    if (!vaultPath || !activeNote || !selectedSnap) return;
    try {
      const res = await invoke<{ ok: boolean; content: string }>("history:restore", {
        vault: vaultPath,
        path: activeNote.path,
        snapshotId: selectedSnap,
      });
      onRestoredNote?.(activeNote.path, res.content);
      setStatus(`Restored snapshot from ${new Date(parseInt(selectedSnap, 10)).toLocaleString()}`);
      await loadData(true);
    } catch (err) {
      setStatus(`Restore failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRestoreTrash = async (trashId: string) => {
    if (!vaultPath) return;
    try {
      const res = await invoke<{ restoredPath: string }>("trash:restore", {
        vault: vaultPath,
        trashId,
      });
      onRestoredTrash?.(res.restoredPath);
      setStatus(`Restored to ${res.restoredPath}`);
      await loadData(true);
    } catch (err) {
      setStatus(`Trash restore failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleEmptyTrash = async () => {
    if (!vaultPath || trash.length === 0) return;
    const confirmed = await appConfirm(
      `Permanently delete ${trash.length} file${trash.length === 1 ? "" : "s"} from Vault Trash? This cannot be undone.`,
    );
    if (!confirmed) return;
    const ids = trash.map((t) => t.id);
    try {
      const res = await invoke<{ removed: number }>("trash:empty", { vault: vaultPath, ids });
      setStatus(`Permanently removed ${res.removed} trashed file(s).`);
      await loadData(true);
    } catch (err) {
      setStatus(`Empty trash failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 9999,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 720,
          maxWidth: "92vw",
          maxHeight: "82vh",
          background: "var(--base)",
          border: "1px solid var(--overlay)",
          borderRadius: 10,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxShadow: "0 16px 48px rgba(0,0,0,0.45)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid var(--overlay)" }}>
          <History size={16} color="var(--mauve)" />
          <span style={{ fontWeight: 600, fontSize: 14, color: "var(--text)" }}>File Recovery &amp; Vault Trash</span>
          <div style={{ display: "flex", gap: 6, marginLeft: 12 }}>
            <button
              onClick={() => setTab("snapshots")}
              style={{
                padding: "4px 10px",
                fontSize: 12,
                borderRadius: 6,
                border: "1px solid var(--overlay)",
                background: tab === "snapshots" ? "var(--surface)" : "transparent",
                color: tab === "snapshots" ? "var(--text)" : "var(--muted)",
                cursor: "pointer",
              }}
            >
              Snapshots ({snapshots.length})
            </button>
            <button
              onClick={() => setTab("trash")}
              style={{
                padding: "4px 10px",
                fontSize: 12,
                borderRadius: 6,
                border: "1px solid var(--overlay)",
                background: tab === "trash" ? "var(--surface)" : "transparent",
                color: tab === "trash" ? "var(--text)" : "var(--muted)",
                cursor: "pointer",
              }}
            >
              Trash ({trash.length})
            </button>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            style={{ marginLeft: "auto", background: "transparent", border: "none", color: "var(--muted)", cursor: "pointer" }}
          >
            <X size={16} />
          </button>
        </div>

        {status && (
          <div style={{
            padding: "8px 16px",
            fontSize: 12,
            background: "var(--mantle)",
            color: /failed|error/i.test(status) ? "var(--red)" : "var(--green)",
            borderBottom: "1px solid var(--overlay)",
          }}>
            {status}
          </div>
        )}

        <div style={{ flex: 1, overflow: "auto", padding: 14 }}>
          {loading ? (
            <div style={{ color: "var(--muted)", fontSize: 12 }}>Loading recovery history…</div>
          ) : tab === "snapshots" ? (
            !activeNote ? (
              <div style={{ color: "var(--muted)", fontSize: 12 }}>Open a Markdown note to inspect its local recovery snapshots.</div>
            ) : snapshots.length === 0 ? (
              <div style={{ color: "var(--muted)", fontSize: 12 }}>
                No local snapshots yet for <strong>{activeNote.path}</strong>. Snapshots are captured automatically every 2 minutes when edits are saved.
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: 12, minHeight: 320 }}>
                <div style={{ borderRight: "1px solid var(--overlay)", paddingRight: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                  {snapshots.map((snap) => (
                    <button
                      key={snap.id}
                      onClick={() => void handleSelectSnapshot(snap.id)}
                      style={{
                        textAlign: "left",
                        padding: "8px 10px",
                        borderRadius: 6,
                        border: selectedSnap === snap.id ? "1px solid var(--mauve)" : "1px solid var(--overlay)",
                        background: selectedSnap === snap.id ? "var(--surface)" : "transparent",
                        color: "var(--text)",
                        fontSize: 12,
                        cursor: "pointer",
                      }}
                    >
                      <div style={{ fontWeight: 500 }}>{new Date(snap.timestamp).toLocaleString()}</div>
                      <div style={{ fontSize: 11, color: "var(--muted)" }}>{snap.size.toLocaleString()} bytes</div>
                    </button>
                  ))}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {selectedSnap ? (
                    <>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <span style={{ fontSize: 12, color: "var(--muted)" }}>Snapshot Preview</span>
                        <button
                          onClick={() => void handleRestoreSnapshot()}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            padding: "5px 10px",
                            fontSize: 12,
                            borderRadius: 6,
                            border: "1px solid var(--mauve)",
                            background: "var(--surface)",
                            color: "var(--text)",
                            cursor: "pointer",
                          }}
                        >
                          <RotateCcw size={12} /> Restore Snapshot
                        </button>
                      </div>
                      <pre
                        style={{
                          flex: 1,
                          margin: 0,
                          padding: 10,
                          borderRadius: 6,
                          background: "var(--mantle)",
                          border: "1px solid var(--overlay)",
                          fontSize: 11,
                          color: "var(--text)",
                          whiteSpace: "pre-wrap",
                          overflow: "auto",
                          maxHeight: 340,
                        }}
                      >
                        {preview}
                      </pre>
                    </>
                  ) : (
                    <div style={{ color: "var(--muted)", fontSize: 12 }}>Select a snapshot on the left to preview or restore.</div>
                  )}
                </div>
              </div>
            )
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: 12, color: "var(--muted)" }}>Vault-local <code>.trash/</code> items</span>
                {trash.length > 0 && (
                  <button
                    onClick={() => void handleEmptyTrash()}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "4px 10px",
                      fontSize: 12,
                      borderRadius: 6,
                      border: "1px solid var(--red)",
                      background: "transparent",
                      color: "var(--red)",
                      cursor: "pointer",
                    }}
                  >
                    <Trash2 size={12} /> Empty Trash
                  </button>
                )}
              </div>
              {trash.length === 0 ? (
                <div style={{ color: "var(--muted)", fontSize: 12 }}>Trash is empty.</div>
              ) : (
                trash.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 10px",
                      borderRadius: 6,
                      border: "1px solid var(--overlay)",
                      background: "var(--surface)",
                    }}
                  >
                    <FileText size={14} color="var(--muted)" />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {item.originalPath}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--muted)" }}>
                        Deleted {new Date(item.deletedAt).toLocaleString()} · {item.size.toLocaleString()} bytes
                      </div>
                    </div>
                    <button
                      onClick={() => void handleRestoreTrash(item.id)}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        padding: "4px 10px",
                        fontSize: 12,
                        borderRadius: 6,
                        border: "1px solid var(--mauve)",
                        background: "var(--base)",
                        color: "var(--text)",
                        cursor: "pointer",
                      }}
                    >
                      <RotateCcw size={12} /> Restore
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
