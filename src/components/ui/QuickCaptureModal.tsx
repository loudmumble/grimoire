import { useState, useEffect, useRef } from "react";
import { Zap, X, CheckSquare } from "lucide-react";
import { useStore } from "@/store";
import {
  appendToDailyNoteSerialized,
  createExclusiveNote,
} from "@/lib/connectors/connectorRuntime";
import { localDateString } from "@/lib/templateEngine";

interface QuickCaptureModalProps {
  open: boolean;
  onClose: () => void;
  onCaptured?: (relPath: string) => void;
}

export default function QuickCaptureModal({ open, onClose, onCaptured }: QuickCaptureModalProps) {
  const vaultPath = useStore((s) => s.vaultPath);
  const [text, setText] = useState("");
  const [target, setTarget] = useState<"daily" | "inbox">("daily");
  const [asTask, setAsTask] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      // Right away: with a delay the first typed letters went to the note behind.
      inputRef.current?.focus();
    }
  }, [open]);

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

  const handleCapture = async () => {
    if (saving) return;
    const trimmed = text.trim();
    if (!trimmed || !vaultPath) return;
    setSaving(true);
    setError(null);
    try {
      const now = new Date();
      const dateStr = localDateString(now);
      const timeStr = now.toTimeString().slice(0, 5);
      const line = asTask ? `- [ ] ${trimmed} *(captured ${timeStr})*` : `- ${trimmed} *(captured ${timeStr})*`;

      if (target === "daily") {
        const dailyPath = await appendToDailyNoteSerialized(vaultPath, line, dateStr);
        setText("");
        onCaptured?.(dailyPath);
        onClose();
      } else {
        const slug = trimmed.slice(0, 48).replace(/[^a-zA-Z0-9 _-]/g, "").trim() || `Capture ${timeStr.replace(":", "")}`;
        const uniqueTag = `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 5)}`;
        const baseInboxPath = `Inbox/${dateStr} - ${slug}-${uniqueTag}.md`;
        const content = `---\ntitle: "${slug}"\ncreated: "${now.toISOString()}"\ntags: [inbox, quick-capture]\n---\n\n# ${slug}\n\n${asTask ? `- [ ] ${trimmed}` : trimmed}\n`;
        const createdPath = await createExclusiveNote(vaultPath, baseInboxPath, content);
        setText("");
        onCaptured?.(createdPath);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.5)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        paddingTop: "14vh",
        zIndex: 9999,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 520,
          maxWidth: "92vw",
          background: "var(--base)",
          border: "1px solid var(--mauve)",
          borderRadius: 10,
          boxShadow: "0 16px 48px rgba(0,0,0,0.45)",
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 14px", borderBottom: "1px solid var(--overlay)" }}>
          <Zap size={14} color="var(--mauve)" />
          <span style={{ fontWeight: 600, fontSize: 13, color: "var(--text)" }}>Quick Capture</span>
          <span style={{ fontSize: 11, color: "var(--muted)" }}>Ctrl/Cmd+Enter to save</span>
          <button
            type="button"
            onClick={onClose}
            style={{ marginLeft: "auto", background: "transparent", border: "none", color: "var(--muted)", cursor: "pointer" }}
          >
            <X size={15} />
          </button>
        </div>

        <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <textarea
            ref={inputRef}
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void handleCapture();
              } else if (e.key === "Escape") {
                onClose();
              }
            }}
            placeholder="Capture a quick note, idea, or task…"
            style={{
              width: "100%",
              resize: "vertical",
              padding: 10,
              borderRadius: 6,
              border: "1px solid var(--overlay)",
              background: "var(--surface)",
              color: "var(--text)",
              fontSize: 13,
              fontFamily: "inherit",
            }}
          />

          {error && <div style={{ fontSize: 11, color: "var(--red)" }}>{error}</div>}

          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value as "daily" | "inbox")}
              style={{
                padding: "4px 8px",
                fontSize: 12,
                borderRadius: 6,
                border: "1px solid var(--overlay)",
                background: "var(--surface)",
                color: "var(--text)",
              }}
            >
              <option value="daily">Append to Today&apos;s Daily Note</option>
              <option value="inbox">Create Inbox Note</option>
            </select>

            <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--muted)", cursor: "pointer" }}>
              <input type="checkbox" checked={asTask} onChange={(e) => setAsTask(e.target.checked)} />
              <CheckSquare size={12} /> Task
            </label>

            <button
              type="button"
              disabled={saving || !text.trim() || !vaultPath}
              onClick={() => void handleCapture()}
              style={{
                marginLeft: "auto",
                padding: "5px 14px",
                fontSize: 12,
                fontWeight: 600,
                borderRadius: 6,
                border: "none",
                background: "var(--mauve)",
                color: "var(--crust)",
                cursor: "pointer",
                opacity: saving || !text.trim() ? 0.6 : 1,
              }}
            >
              {saving ? "Saving…" : "Capture"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
