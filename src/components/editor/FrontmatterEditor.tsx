import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { ChevronDown, ChevronRight, Plus, X } from "lucide-react";
import { useStore } from "@/store";
import { commitLiveEditorContent } from "@/lib/liveContent";
import {
  parseFrontmatterProps,
  serialiseFrontmatterProps,
  defaultValueForType,
  type PropEntry,
  type PropType,
} from "@/lib/frontmatter";

interface FrontmatterEditorProps {
  content: string;
  onChange: (newContent: string) => void;
  readOnly?: boolean;
}

const TYPES: PropType[] = ["text", "list", "number", "date", "checkbox"];

/**
 * Structured "Properties" editor — edit ANY frontmatter key with a
 * type-appropriate widget (text / list / number / date / checkbox), add new
 * properties, and remove them. Parsing/serialisation live in lib/frontmatter
 * (unit-tested). Text edits commit on blur to avoid rewriting note content on
 * every keystroke.
 */
export default function FrontmatterEditor({ content, onChange, readOnly = false }: FrontmatterEditorProps) {
  const [open, setOpen] = useState(false);
  const activeNoteId = useStore((s) => s.activeTabId ?? s.activeNoteId);
  const containerRef = useRef<HTMLDivElement>(null);

  const parsed = useMemo(() => parseFrontmatterProps(content), [content]);
  const parsedSignature = useMemo(() => JSON.stringify(parsed.props), [parsed.props]);
  const [draft, setDraft] = useState<PropEntry[]>(parsed.props);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const contentRef = useRef(content);
  contentRef.current = content;

  // Resync drafts when the active note changes OR when YAML is edited externally
  // (e.g. Source/Vim mode) while focus is outside the Properties panel.
  useEffect(() => {
    const hasInternalFocus = Boolean(containerRef.current && containerRef.current.contains(document.activeElement));
    if (!hasInternalFocus) {
      setDraft(parseFrontmatterProps(contentRef.current).props);
    }
  }, [activeNoteId, parsedSignature]);

  // Serialise the given props with the authoritative live body and push to content.
  const applyProps = useCallback((next: PropEntry[]) => {
    if (readOnly) return;
    if (activeNoteId) {
      commitLiveEditorContent(activeNoteId);
    }
    const authoritative = activeNoteId
      ? useStore.getState().getNoteContent(activeNoteId)
      : contentRef.current;
    const { body } = parseFrontmatterProps(authoritative);
    const updated = serialiseFrontmatterProps(next, body);
    contentRef.current = updated;
    onChange(updated);
    if (activeNoteId) {
      useStore.getState().forceSetNoteContent(activeNoteId, updated);
      useStore.getState().bumpExternalVersion(activeNoteId);
    }
  }, [activeNoteId, onChange, readOnly]);

  const commit = useCallback((next: PropEntry[]) => {
    applyProps(next);
  }, [applyProps]);

  const setLocal = useCallback((i: number, patch: Partial<PropEntry>) => {
    if (readOnly) return;
    setDraft((d) => d.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  }, [readOnly]);

  const commitNow = useCallback(() => commit(draftRef.current), [commit]);

  const changeType = useCallback((i: number, type: PropType) => {
    if (readOnly) return;
    const next = draftRef.current.map((p, j) => (j === i ? { ...p, type, value: defaultValueForType(type) } : p));
    setDraft(next);
    applyProps(next);
  }, [applyProps, readOnly]);

  const removeAt = useCallback((i: number) => {
    if (readOnly) return;
    const next = draftRef.current.filter((_, j) => j !== i);
    setDraft(next);
    applyProps(next);
  }, [applyProps, readOnly]);

  const addProperty = useCallback(() => {
    if (readOnly) return;
    setOpen(true);
    setDraft((d) => [...d, { key: "", type: "text", value: "" }]);
  }, [readOnly]);

  const hasFrontmatter = parsed.hasFrontmatter;

  return (
    <div ref={containerRef} style={styles.container}>
      <button type="button" style={styles.toggle} onClick={() => setOpen((o) => !o)} title={open ? "Collapse properties" : "Expand properties"}>
        {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        <span style={styles.toggleLabel}>
          Properties
          {!hasFrontmatter && draft.length === 0 && <span style={styles.badge}>none</span>}
          {draft.length > 0 && <span style={styles.badge}>{draft.length}</span>}
        </span>
      </button>

      {open && (
        <div style={styles.fields}>
          {draft.map((p, i) => (
            <div key={i} style={styles.row}>
              <input
                style={styles.keyInput}
                value={p.key}
                disabled={readOnly}
                placeholder="property"
                onChange={(e) => setLocal(i, { key: e.target.value.replace(/[^\w-]/g, "") })}
                onBlur={commitNow}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              />
              <select style={styles.typeSelect} value={p.type} disabled={readOnly} onChange={(e) => changeType(i, e.target.value as PropType)} title="Property type">
                {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <div style={{ flex: 1, display: "flex", pointerEvents: readOnly ? "none" : "auto", opacity: readOnly ? 0.7 : 1 }}>
                <PropValue entry={p} onLocal={(v) => setLocal(i, { value: v })} onCommit={commitNow} />
              </div>
              {!readOnly && (
                <button type="button" style={styles.removeBtn} onClick={() => removeAt(i)} title="Remove property"><X size={11} /></button>
              )}
            </div>
          ))}
          {!readOnly && (
            <button type="button" style={styles.addBtn} onClick={addProperty}><Plus size={11} /> Add property</button>
          )}
        </div>
      )}
    </div>
  );
}

function ListPropInput({ value, onLocal, onCommit }: { value: string[]; onLocal: (v: string[]) => void; onCommit: () => void }) {
  const joined = value.join(", ");
  const [draft, setDraft] = useState(joined);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(joined);
  }, [joined, focused]);

  return (
    <input
      style={styles.valueInput}
      value={draft}
      placeholder="item1, item2"
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        onLocal(raw.split(",").map((t) => t.trim()).filter(Boolean));
      }}
      onBlur={() => {
        setFocused(false);
        onCommit();
      }}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
    />
  );
}

function PropValue({ entry, onLocal, onCommit }: { entry: PropEntry; onLocal: (v: string | string[]) => void; onCommit: () => void }) {
  if (entry.type === "checkbox") {
    return (
      <input
        type="checkbox"
        style={{ ...styles.valueBase, width: 16, flex: "0 0 auto", accentColor: "var(--mauve)" }}
        checked={entry.value === "true"}
        onChange={(e) => { onLocal(e.target.checked ? "true" : "false"); setTimeout(onCommit, 0); }}
      />
    );
  }
  if (entry.type === "list") {
    const arr = Array.isArray(entry.value) ? entry.value : String(entry.value).split(",").map((t) => t.trim()).filter(Boolean);
    return <ListPropInput value={arr} onLocal={onLocal} onCommit={onCommit} />;
  }
  const v = Array.isArray(entry.value) ? entry.value.join(", ") : entry.value;
  return (
    <input
      style={styles.valueInput}
      type={entry.type === "date" ? "date" : entry.type === "number" ? "number" : "text"}
      value={v}
      onChange={(e) => onLocal(e.target.value)}
      onBlur={onCommit}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
    />
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { borderBottom: "1px solid var(--overlay)", background: "var(--surface)", flexShrink: 0 },
  toggle: { display: "flex", alignItems: "center", gap: 5, width: "100%", padding: "5px 16px", cursor: "pointer", color: "var(--muted)", fontSize: 11 },
  toggleLabel: { flex: 1, textAlign: "left" },
  badge: { marginLeft: 6, fontSize: 9, background: "var(--overlay)", color: "var(--muted)", padding: "1px 5px", borderRadius: 8 },
  fields: { padding: "8px 16px 10px", display: "flex", flexDirection: "column", gap: 6, borderTop: "1px solid var(--overlay)" },
  row: { display: "flex", alignItems: "center", gap: 6 },
  keyInput: { width: 110, flexShrink: 0, fontSize: 12, color: "var(--text)", background: "var(--overlay)", padding: "4px 8px", borderRadius: 5, border: "1px solid transparent" },
  typeSelect: { fontSize: 10, color: "var(--muted)", background: "var(--crust, var(--overlay))", border: "1px solid var(--overlay)", borderRadius: 5, padding: "3px 4px", flexShrink: 0 },
  valueBase: { fontSize: 12, color: "var(--text)" },
  valueInput: { flex: 1, minWidth: 0, fontSize: 12, color: "var(--text)", background: "var(--overlay)", padding: "4px 8px", borderRadius: 5, border: "1px solid transparent" },
  removeBtn: { display: "flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, flexShrink: 0, color: "var(--muted)", background: "transparent", border: "none", borderRadius: 4, cursor: "pointer" },
  addBtn: { marginTop: 4, alignSelf: "flex-start", display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--lavender)", background: "var(--overlay)", padding: "4px 10px", borderRadius: 5, cursor: "pointer", border: "none" },
};
