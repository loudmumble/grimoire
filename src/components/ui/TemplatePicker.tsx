/**
 * TemplatePicker — choose a template note to insert. Imperative, like
 * FolderPicker. Lists `.md` notes from the templates folder (default
 * "Templates"). Resolves with the chosen note path, or null if cancelled.
 *
 *   const path = await openTemplatePicker(templateNotes);
 */
import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { createPortal } from "react-dom";
import { FileText, Search } from "lucide-react";

export interface TemplateItem {
  path: string;
  title: string;
}

type Request = { items: TemplateItem[]; resolve: (path: string | null) => void };

let pushReq: (r: Request) => void = () => {
  /* not mounted — no-op fallback */
};

export function openTemplatePicker(items: TemplateItem[]): Promise<string | null> {
  return new Promise((resolve) => pushReq({ items, resolve }));
}

export default function TemplatePickerHost() {
  const [queue, setQueue] = useState<Request[]>([]);
  const current = queue[0] ?? null;

  useEffect(() => {
    pushReq = (r) => setQueue((q) => [...q, r]);
    return () => {
      pushReq = () => {
        /* unmounted — no-op fallback */
      };
    };
  }, []);

  const finish = useCallback((path: string | null) => {
    setQueue((q) => {
      q[0]?.resolve(path);
      return q.slice(1);
    });
  }, []);

  if (!current) return null;
  return <Picker items={current.items} onPick={finish} />;
}

function Picker({ items, onPick }: { items: TemplateItem[]; onPick: (p: string | null) => void }) {
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((i) => i.title.toLowerCase().includes(q)) : items;
  }, [items, query]);

  useEffect(() => { setSelectedIdx(0); }, [query]);

  useEffect(() => {
    const el = itemRefs.current[selectedIdx];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [selectedIdx]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onPick(null);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(i + 1, Math.max(0, filtered.length - 1)));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(i - 1, 0));
      } else if (e.key === "Enter" && filtered[selectedIdx]) {
        e.preventDefault();
        onPick(filtered[selectedIdx].path);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [filtered, selectedIdx, onPick]);

  return createPortal(
    <div style={backdrop} onMouseDown={() => onPick(null)}>
      <div style={modal} onMouseDown={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", borderBottom: "1px solid var(--overlay)" }}>
          <Search size={14} color="var(--muted)" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Insert template…"
            style={{ flex: 1, background: "transparent", border: "none", outline: "none", color: "var(--text)", fontSize: 13 }}
          />
        </div>
        <div style={{ maxHeight: 320, overflowY: "auto", padding: 4 }}>
          {filtered.length === 0 ? (
            <div style={{ padding: 16, color: "var(--muted)", fontSize: 12, lineHeight: 1.5 }}>
              No templates found. Create notes in a <b>Templates</b> folder in your vault — they’ll
              appear here with their variables ({"{{date}}"}, {"{{title}}"}, {"{{cursor}}"}…) filled in on insert.
            </div>
          ) : (
            filtered.map((t, idx) => (
              <button
                type="button"
                ref={(node) => { itemRefs.current[idx] = node; }}
                key={t.path}
                onClick={() => onPick(t.path)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  width: "100%",
                  textAlign: "left",
                  padding: "8px 10px",
                  border: "none",
                  background: idx === selectedIdx ? "var(--overlay)" : "transparent",
                  color: "var(--text)",
                  borderRadius: 6,
                  cursor: "pointer",
                  fontSize: 12.5,
                }}
                onMouseEnter={() => setSelectedIdx(idx)}
              >
                <FileText size={13} style={{ opacity: 0.6, flexShrink: 0 }} /> {t.title}
              </button>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const backdrop: React.CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)",
  display: "flex", alignItems: "flex-start", justifyContent: "center", paddingTop: "12vh", zIndex: 10000,
};
const modal: React.CSSProperties = {
  width: "min(520px, 92vw)", background: "var(--surface)", border: "1px solid var(--overlay)",
  borderRadius: 10, boxShadow: "0 12px 40px rgba(0,0,0,0.5)", overflow: "hidden",
};
