import { useEffect, useMemo } from "react";
import { GitMerge, X, Check, FileDiff } from "lucide-react";

export interface ConflictMergeTarget {
  noteId: string;
  notePath: string;
  conflictPath: string;
  localContent: string;
  remoteContent: string;
}

interface ConflictMergeModalProps {
  conflict: ConflictMergeTarget;
  onResolve: (choice: "mine" | "theirs" | "both") => void;
  onClose: () => void;
}

export default function ConflictMergeModal({
  conflict,
  onResolve,
  onClose,
}: ConflictMergeModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const { localLines, remoteLines, diffIndices } = useMemo(() => {
    const l = conflict.localContent.split(/\r?\n/);
    const r = conflict.remoteContent.split(/\r?\n/);
    const max = Math.max(l.length, r.length);
    const diffs = new Set<number>();
    for (let i = 0; i < max; i++) {
      if ((l[i] ?? "") !== (r[i] ?? "")) diffs.add(i);
    }
    return { localLines: l, remoteLines: r, diffIndices: diffs };
  }, [conflict]);

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1300,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(960px, 95vw)",
          maxHeight: "86vh",
          background: "var(--surface)",
          border: "1px solid var(--overlay)",
          borderRadius: 10,
          boxShadow: "0 20px 60px rgba(0,0,0,0.55)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "12px 16px",
            borderBottom: "1px solid var(--overlay)",
            background: "var(--mantle)",
          }}
        >
          <GitMerge size={15} color="var(--peach)" />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>
              Resolve Sync Conflict — {conflict.notePath}
            </div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>
              Sidecar: {conflict.conflictPath.split("/").pop()} · {diffIndices.size} differing line{diffIndices.size === 1 ? "" : "s"}
            </div>
          </div>
          <button
            onClick={onClose}
            style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer" }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Side-by-side diff */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            flex: 1,
            minHeight: 260,
            overflow: "hidden",
          }}
        >
          {/* Local pane */}
          <div style={{ display: "flex", flexDirection: "column", borderRight: "1px solid var(--overlay)", overflow: "hidden" }}>
            <div style={{ padding: "6px 12px", fontSize: 11, fontWeight: 600, color: "var(--blue)", background: "var(--bg)", borderBottom: "1px solid var(--overlay)" }}>
              Your Local Version ({localLines.length} lines)
            </div>
            <pre
              style={{
                flex: 1,
                margin: 0,
                padding: 10,
                overflow: "auto",
                fontSize: 12,
                lineHeight: 1.5,
                fontFamily: "var(--font-mono, monospace)",
                color: "var(--text)",
              }}
            >
              {localLines.map((line, i) => (
                <div
                  key={i}
                  style={{
                    background: diffIndices.has(i) ? "rgba(137, 180, 250, 0.14)" : "transparent",
                    padding: "0 4px",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  <span style={{ color: "var(--muted)", marginRight: 8, userSelect: "none" }}>
                    {String(i + 1).padStart(3, " ")}
                  </span>
                  {line || " "}
                </div>
              ))}
            </pre>
          </div>

          {/* Remote pane */}
          <div style={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <div style={{ padding: "6px 12px", fontSize: 11, fontWeight: 600, color: "var(--peach)", background: "var(--bg)", borderBottom: "1px solid var(--overlay)" }}>
              Remote / Incoming Version ({remoteLines.length} lines)
            </div>
            <pre
              style={{
                flex: 1,
                margin: 0,
                padding: 10,
                overflow: "auto",
                fontSize: 12,
                lineHeight: 1.5,
                fontFamily: "var(--font-mono, monospace)",
                color: "var(--text)",
              }}
            >
              {remoteLines.map((line, i) => (
                <div
                  key={i}
                  style={{
                    background: diffIndices.has(i) ? "rgba(250, 179, 135, 0.14)" : "transparent",
                    padding: "0 4px",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  <span style={{ color: "var(--muted)", marginRight: 8, userSelect: "none" }}>
                    {String(i + 1).padStart(3, " ")}
                  </span>
                  {line || " "}
                </div>
              ))}
            </pre>
          </div>
        </div>

        {/* Actions */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 8,
            padding: "10px 16px",
            borderTop: "1px solid var(--overlay)",
            background: "var(--mantle)",
          }}
        >
          <button
            onClick={() => onResolve("mine")}
            style={{
              display: "flex", alignItems: "center", gap: 5,
              padding: "6px 14px", borderRadius: 6, border: "1px solid var(--blue)",
              background: "rgba(137, 180, 250, 0.14)", color: "var(--blue)",
              fontSize: 12, fontWeight: 600, cursor: "pointer",
            }}
          >
            <Check size={13} /> Keep Mine
          </button>
          <button
            onClick={() => onResolve("theirs")}
            style={{
              display: "flex", alignItems: "center", gap: 5,
              padding: "6px 14px", borderRadius: 6, border: "1px solid var(--peach)",
              background: "rgba(250, 179, 135, 0.14)", color: "var(--peach)",
              fontSize: 12, fontWeight: 600, cursor: "pointer",
            }}
          >
            <FileDiff size={13} /> Take Theirs
          </button>
          <button
            onClick={() => onResolve("both")}
            style={{
              display: "flex", alignItems: "center", gap: 5,
              padding: "6px 14px", borderRadius: 6, border: "none",
              background: "var(--green)", color: "var(--bg)",
              fontSize: 12, fontWeight: 600, cursor: "pointer",
            }}
          >
            <GitMerge size={13} /> Keep Both
          </button>
        </div>
      </div>
    </div>
  );
}
