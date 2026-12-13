import { useState, useRef, useEffect, useCallback } from "react";
import { X, ChevronUp, ChevronDown, CaseSensitive, Regex, Type } from "lucide-react";
import { getActiveEditorView } from "./editorViewRef";
import { getActiveCmEditorView } from "./cmEditorViewRef";
import { TextSelection } from "@milkdown/prose/state";
import type { Node as PmNode } from "@milkdown/prose/model";

export type FindBarMode = "edit" | "source" | "read";

interface FindBarProps {
  onClose: () => void;
  mode?: FindBarMode;
  /** Raw markdown content — used for word count in source/read modes */
  content?: string;
  /** Ref to the reading-mode scroll container for DOM text search */
  readingContainerRef?: React.RefObject<HTMLDivElement | null>;
  /** Start with the Replace input expanded (e.g. Ctrl+H or Replace menu item) */
  initialShowReplace?: boolean;
}

export interface TextMap {
  text: string;
  mapping: number[];
}

// Build a text map that maps a 1D string to ProseMirror document positions.
export function buildTextMap(doc: PmNode): TextMap {
  let text = "";
  const mapping: number[] = [];
  let seenBlock = false;
  doc.descendants((node, pos) => {
    if (node.isText) {
      const t = node.text || "";
      for (let i = 0; i < t.length; i++) {
        text += t[i];
        mapping.push(pos + i);
      }
    } else if (node.isTextblock) {
      if (seenBlock) {
        text += "\n";
        mapping.push(pos + 1);
      }
      seenBlock = true;
    }
    return true;
  });
  return { text, mapping };
}

interface MatchRange {
  from: number;
  to: number;
}

// ── Reading-mode DOM helpers ──────────────────────────────────────────────────

interface DomTextNode {
  node: Text;
  start: number;
}

function buildDomTextMap(container: HTMLElement): { text: string; nodes: DomTextNode[] } {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parentTag = node.parentElement?.tagName;
      if (parentTag === "STYLE" || parentTag === "SCRIPT" || parentTag === "NOSCRIPT") {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: DomTextNode[] = [];
  let text = "";
  let tn: Node | null;
  while ((tn = walker.nextNode()) !== null) {
    const t = tn as Text;
    nodes.push({ node: t, start: text.length });
    text += t.textContent || "";
  }
  return { text, nodes };
}

function createDomRange(nodes: DomTextNode[], from: number, to: number): Range | null {
  const range = document.createRange();
  let startNode: Text | null = null, startOffset = 0;
  let endNode: Text | null = null, endOffset = 0;
  for (const { node, start } of nodes) {
    const len = node.textContent?.length ?? 0;
    const end = start + len;
    if (!startNode && from >= start && from < end) {
      startNode = node;
      startOffset = from - start;
    }
    if (!endNode && to > start && to <= end) {
      endNode = node;
      endOffset = to - start;
    }
    if (startNode && endNode) break;
  }
  if (!startNode || !endNode) return null;
  try {
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return range;
  } catch {
    return null;
  }
}

function applyReadingHighlights(domRanges: (Range | null)[], activeIdx: number, container: HTMLElement | null) {
  if (!("highlights" in CSS)) return;
  const reg = CSS.highlights as unknown as { set(n: string, h: unknown): void; delete(n: string): void };
  reg.delete("grimoire-find");
  reg.delete("grimoire-find-active");
  const valid = domRanges.filter((r): r is Range => r !== null);
  if (valid.length > 0) {
    reg.set("grimoire-find", new Highlight(...valid));
  }
  const active = domRanges[activeIdx];
  if (active) {
    reg.set("grimoire-find-active", new Highlight(active));
    if (container) {
      const rect = active.getBoundingClientRect();
      const cRect = container.getBoundingClientRect();
      container.scrollTo({ top: Math.max(0, container.scrollTop + rect.top - cRect.top - container.clientHeight * 0.3), behavior: "smooth" });
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────

export default function FindBar({ onClose, mode = "edit", content, readingContainerRef, initialShowReplace = false }: FindBarProps) {
  const [query, setQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [expanded, setExpanded] = useState(initialShowReplace);

  useEffect(() => {
    if (initialShowReplace) setExpanded(true);
  }, [initialShowReplace]);

  const [matches, setMatches] = useState<MatchRange[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);

  const [gotoLine, setGotoLine] = useState("");
  const [wordStats, setWordStats] = useState({ selected: 0, total: 0 });

  const inputRef = useRef<HTMLInputElement>(null);
  // ProseMirror doc cache for edit mode
  const textMapCache = useRef<{ doc: PmNode; textMap: TextMap } | null>(null);
  // DOM range cache for reading mode
  const domRangesRef = useRef<(Range | null)[]>([]);

  // ── Word stats ──────────────────────────────────────────────────────────────
  useEffect(() => {
    const updateStats = () => {
      if (mode === "source") {
        const cmView = getActiveCmEditorView();
        if (!cmView) return;
        const text = cmView.state.doc.toString();
        setWordStats({ selected: 0, total: text.split(/\s+/).filter(Boolean).length });
        return;
      }
      if (mode === "read") {
        const container = readingContainerRef?.current;
        const text = container ? buildDomTextMap(container).text : (content ?? "");
        setWordStats({ selected: 0, total: text.split(/\s+/).filter(Boolean).length });
        return;
      }
      // edit mode
      const view = getActiveEditorView();
      if (!view) return;
      const docText = view.state.doc.textContent;
      const total = docText.split(/\s+/).filter(Boolean).length;
      let selected = 0;
      if (!view.state.selection.empty) {
        const selText = view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, " ");
        selected = selText.split(/\s+/).filter(Boolean).length;
      }
      setWordStats({ selected, total });
    };
    updateStats();
    const interval = setInterval(updateStats, 1000);
    return () => clearInterval(interval);
  }, [mode, content, readingContainerRef]);

  // Cleanup reading highlights on unmount
  useEffect(() => {
    return () => {
      if ("highlights" in CSS) {
        const reg = CSS.highlights as unknown as { delete(n: string): void };
        reg.delete("grimoire-find");
        reg.delete("grimoire-find-active");
      }
    };
  }, []);

  // ── Match highlighting ──────────────────────────────────────────────────────
  const highlightMatch = useCallback((match: MatchRange, focusEditor = false) => {
    if (mode === "read") return; // handled by applyReadingHighlights
    if (mode === "source") {
      const cmView = getActiveCmEditorView();
      if (!cmView) return;
      cmView.dispatch({
        selection: { anchor: match.from, head: match.to },
        scrollIntoView: true,
      });
      if (focusEditor) cmView.focus();
      return;
    }
    // edit mode
    const view = getActiveEditorView();
    if (!view) return;
    try {
      const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, match.from, match.to));
      tr.scrollIntoView();
      view.dispatch(tr);
      if (focusEditor) view.focus();
    } catch {
      // ignore race conditions
    }
  }, [mode]);

  // ── Compute matches ─────────────────────────────────────────────────────────
  const computeMatches = useCallback((q: string, isCase: boolean, isRegex: boolean) => {
    if (!q) {
      setMatches([]);
      setActiveIndex(-1);
      if (mode === "read") {
        domRangesRef.current = [];
        applyReadingHighlights([], -1, readingContainerRef?.current ?? null);
      }
      return;
    }

    // ── Source mode ──
    if (mode === "source") {
      const cmView = getActiveCmEditorView();
      if (!cmView) { setMatches([]); setActiveIndex(-1); return; }
      const docText = cmView.state.doc.toString();
      const newMatches: MatchRange[] = [];
      if (isRegex) {
        try {
          const re = new RegExp(q, isCase ? "g" : "gi");
          let m;
          while ((m = re.exec(docText)) !== null) {
            if (m[0].length === 0) break;
            newMatches.push({ from: m.index, to: m.index + m[0].length });
          }
        } catch { /* invalid regex */ }
      } else {
        const searchTarget = isCase ? docText : docText.toLowerCase();
        const searchTerm = isCase ? q : q.toLowerCase();
        let pos = 0;
        while ((pos = searchTarget.indexOf(searchTerm, pos)) !== -1) {
          newMatches.push({ from: pos, to: pos + searchTerm.length });
          pos += searchTerm.length;
        }
      }
      setMatches(newMatches);
      if (newMatches.length > 0) {
        const cursor = cmView.state.selection.main.anchor;
        let nearest = 0;
        for (let i = 0; i < newMatches.length; i++) {
          if (newMatches[i].from >= cursor) { nearest = i; break; }
        }
        setActiveIndex(nearest);
        cmView.dispatch({
          selection: { anchor: newMatches[nearest].from, head: newMatches[nearest].to },
          scrollIntoView: true,
        });
      } else {
        setActiveIndex(-1);
      }
      return;
    }

    // ── Reading mode ──
    if (mode === "read") {
      const container = readingContainerRef?.current;
      if (!container) { setMatches([]); setActiveIndex(-1); return; }
      const { text: domText, nodes: textNodes } = buildDomTextMap(container);
      const newMatches: MatchRange[] = [];
      if (isRegex) {
        try {
          const re = new RegExp(q, isCase ? "g" : "gi");
          let m;
          while ((m = re.exec(domText)) !== null) {
            if (m[0].length === 0) break;
            newMatches.push({ from: m.index, to: m.index + m[0].length });
          }
        } catch { /* invalid regex */ }
      } else {
        const searchTarget = isCase ? domText : domText.toLowerCase();
        const searchTerm = isCase ? q : q.toLowerCase();
        let pos = 0;
        while ((pos = searchTarget.indexOf(searchTerm, pos)) !== -1) {
          newMatches.push({ from: pos, to: pos + searchTerm.length });
          pos += searchTerm.length;
        }
      }
      const newDomRanges = newMatches.map(({ from, to }) => createDomRange(textNodes, from, to));
      domRangesRef.current = newDomRanges;
      setMatches(newMatches);
      if (newMatches.length > 0) {
        setActiveIndex(0);
        applyReadingHighlights(newDomRanges, 0, container);
      } else {
        setActiveIndex(-1);
        applyReadingHighlights([], -1, null);
      }
      return;
    }

    // ── Edit mode ──
    const view = getActiveEditorView();
    if (!view) { setMatches([]); setActiveIndex(-1); return; }
    const doc = view.state.doc;
    let textMap: TextMap;
    if (textMapCache.current && textMapCache.current.doc === doc) {
      textMap = textMapCache.current.textMap;
    } else {
      textMap = buildTextMap(doc);
      textMapCache.current = { doc, textMap };
    }
    const { text, mapping } = textMap;
    const newMatches: MatchRange[] = [];
    if (isRegex) {
      try {
        const re = new RegExp(q, isCase ? "g" : "gi");
        let m;
        while ((m = re.exec(text)) !== null) {
          if (m[0].length === 0) break;
          const startIdx = m.index;
          const endIdx = m.index + m[0].length;
          if (startIdx < mapping.length && endIdx - 1 < mapping.length) {
            newMatches.push({ from: mapping[startIdx], to: mapping[endIdx - 1] + 1 });
          }
        }
      } catch { /* invalid regex */ }
    } else {
      const searchTarget = isCase ? text : text.toLowerCase();
      const searchTerm = isCase ? q : q.toLowerCase();
      let pos = 0;
      while ((pos = searchTarget.indexOf(searchTerm, pos)) !== -1) {
        const startIdx = pos;
        const endIdx = pos + searchTerm.length;
        if (startIdx < mapping.length && endIdx - 1 < mapping.length) {
          newMatches.push({ from: mapping[startIdx], to: mapping[endIdx - 1] + 1 });
        }
        pos += searchTerm.length;
      }
    }
    setMatches(newMatches);
    if (newMatches.length > 0) {
      const cursor = view.state.selection.from;
      let nearest = 0;
      for (let i = 0; i < newMatches.length; i++) {
        if (newMatches[i].from >= cursor) { nearest = i; break; }
      }
      setActiveIndex(nearest);
      highlightMatch(newMatches[nearest], false);
    } else {
      setActiveIndex(-1);
    }
  }, [highlightMatch, mode, readingContainerRef]);

  useEffect(() => {
    const timer = setTimeout(() => computeMatches(query, caseSensitive, useRegex), 200);
    return () => clearTimeout(timer);
  }, [query, caseSensitive, useRegex, computeMatches]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  // Navigating matches MUST keep focus in the find input. Passing focusEditor=true
  // here moves focus into the editor with the match selected — then the next Enter
  // (users press Enter repeatedly to cycle) lands in the editor and REPLACES the
  // selected match text, erasing the very text being searched for. Never focus the
  // editor on navigation; the match still scrolls into view via highlightMatch.
  const nextMatch = () => {
    if (matches.length === 0) return;
    const nextIdx = (activeIndex + 1) % matches.length;
    setActiveIndex(nextIdx);
    if (mode === "read") {
      applyReadingHighlights(domRangesRef.current, nextIdx, readingContainerRef?.current ?? null);
    } else {
      highlightMatch(matches[nextIdx], false);
    }
  };

  const prevMatch = () => {
    if (matches.length === 0) return;
    const prevIdx = activeIndex <= 0 ? matches.length - 1 : activeIndex - 1;
    setActiveIndex(prevIdx);
    if (mode === "read") {
      applyReadingHighlights(domRangesRef.current, prevIdx, readingContainerRef?.current ?? null);
    } else {
      highlightMatch(matches[prevIdx], false);
    }
  };

  const doReplace = () => {
    if (mode === "source") {
      const cmView = getActiveCmEditorView();
      if (!cmView || activeIndex < 0 || activeIndex >= matches.length) return;
      const match = matches[activeIndex];
      cmView.dispatch({
        changes: { from: match.from, to: match.to, insert: replaceText },
        selection: { anchor: match.from + replaceText.length },
        scrollIntoView: true,
      });
      cmView.focus();
      computeMatches(query, caseSensitive, useRegex);
      return;
    }
    if (mode === "read") return; // reading mode is not editable
    const view = getActiveEditorView();
    if (!view || activeIndex < 0 || activeIndex >= matches.length) return;
    const match = matches[activeIndex];
    const tr = replaceText
      ? view.state.tr.replaceWith(match.from, match.to, view.state.schema.text(replaceText))
      : view.state.tr.delete(match.from, match.to);
    view.dispatch(tr);
    view.focus();
    computeMatches(query, caseSensitive, useRegex);
  };

  const doReplaceAll = () => {
    if (mode === "source") {
      const cmView = getActiveCmEditorView();
      if (!cmView || matches.length === 0) return;
      cmView.dispatch({ changes: matches.map(({ from, to }) => ({ from, to, insert: replaceText })) });
      cmView.focus();
      computeMatches(query, caseSensitive, useRegex);
      return;
    }
    if (mode === "read") return;
    const view = getActiveEditorView();
    if (!view || matches.length === 0) return;
    let tr = view.state.tr;
    for (let i = matches.length - 1; i >= 0; i--) {
      const match = matches[i];
      tr = replaceText
        ? tr.replaceWith(match.from, match.to, view.state.schema.text(replaceText))
        : tr.delete(match.from, match.to);
    }
    view.dispatch(tr);
    view.focus();
    computeMatches(query, caseSensitive, useRegex);
  };

  const doGotoLine = (e: React.FormEvent) => {
    e.preventDefault();
    const line = parseInt(gotoLine);
    if (isNaN(line) || line <= 0) return;

    if (mode === "source") {
      const cmView = getActiveCmEditorView();
      if (!cmView) return;
      const lineCount = cmView.state.doc.lines;
      const targetLine = Math.min(line, lineCount);
      const lineObj = cmView.state.doc.line(targetLine);
      cmView.dispatch({ selection: { anchor: lineObj.from }, scrollIntoView: true });
      cmView.focus();
      return;
    }
    if (mode === "read") return;
    const view = getActiveEditorView();
    if (!view) return;
    const { text, mapping } = buildTextMap(view.state.doc);
    let currentLine = 1;
    let pos = 0;
    for (let i = 0; i < text.length; i++) {
      if (currentLine === line) { pos = mapping[i]; break; }
      if (text[i] === "\n") currentLine++;
    }
    if (pos > 0) {
      const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, pos, pos));
      tr.scrollIntoView();
      view.dispatch(tr);
      view.focus();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      // preventDefault + stopPropagation so Enter can never reach the editor and
      // mutate the note — it only cycles matches while focus stays in this input.
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) prevMatch();
      else nextMatch();
    }
  };

  const canReplace = mode !== "read";

  return (
    <div style={containerStyle}>
      {/* Primary Row */}
      <div style={rowStyle}>
        {canReplace && (
          <button onClick={() => setExpanded(!expanded)} style={iconBtnStyle} title="Toggle Replace">
            {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
        )}
        {!canReplace && <div style={{ width: 22 }} />}
        <div style={inputWrapperStyle}>
          <input
            ref={inputRef}
            style={inputStyle}
            placeholder="Find in note"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <button onClick={() => setCaseSensitive(!caseSensitive)} style={{ ...toggleBtnStyle, background: caseSensitive ? "var(--overlay)" : "transparent" }} title="Match Case">
            <CaseSensitive size={12} />
          </button>
          <button onClick={() => setUseRegex(!useRegex)} style={{ ...toggleBtnStyle, background: useRegex ? "var(--overlay)" : "transparent" }} title="Use Regular Expression">
            <Regex size={12} />
          </button>
        </div>
        <span style={matchCountStyle}>
          {matches.length > 0 ? `${activeIndex + 1} of ${matches.length}` : "No results"}
        </span>
        <button onClick={prevMatch} style={iconBtnStyle} title="Previous Match (Shift+Enter)">
          <ChevronUp size={14} />
        </button>
        <button onClick={nextMatch} style={iconBtnStyle} title="Next Match (Enter)">
          <ChevronDown size={14} />
        </button>
        <button onClick={onClose} style={iconBtnStyle} title="Close (Esc)">
          <X size={14} />
        </button>
      </div>

      {/* Replace Row */}
      {canReplace && expanded && (
        <div style={rowStyle}>
          <div style={{ width: 22 }} />
          <div style={inputWrapperStyle}>
            <input
              style={inputStyle}
              placeholder="Replace"
              value={replaceText}
              onChange={(e) => setReplaceText(e.target.value)}
            />
          </div>
          <button onClick={doReplace} disabled={matches.length === 0} style={{ ...actionBtnStyle, minWidth: 60 }} title="Replace">
            Replace
          </button>
          <button onClick={doReplaceAll} disabled={matches.length === 0} style={{ ...actionBtnStyle, minWidth: 60 }} title="Replace All">
            All
          </button>
        </div>
      )}

      {/* Footer / Stats */}
      <div style={footerStyle}>
        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <Type size={10} color="var(--blue)" />
          {wordStats.selected > 0 ? `${wordStats.selected} of ` : ""}{wordStats.total} words
        </span>
        {mode !== "read" && (
          <form onSubmit={doGotoLine} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span style={{ color: "var(--subtext0)" }}>Line:</span>
            <input
              style={{ ...inputStyle, width: 40, border: "1px solid var(--overlay)", padding: "2px 4px", fontSize: 10 }}
              value={gotoLine}
              onChange={(e) => setGotoLine(e.target.value)}
              placeholder="Go"
            />
          </form>
        )}
      </div>
    </div>
  );
}

const containerStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  background: "var(--surface)",
  borderBottom: "1px solid var(--overlay)",
  borderLeft: "1px solid var(--overlay)",
  position: "absolute",
  top: 0,
  right: 16,
  minWidth: 320,
  maxWidth: 400,
  zIndex: 100,
  boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
  borderBottomLeftRadius: 6,
  borderBottomRightRadius: 6,
  padding: "6px 8px",
  gap: 4,
};

const rowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
};

const inputWrapperStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  flex: 1,
  background: "var(--crust)",
  border: "1px solid var(--overlay)",
  borderRadius: 4,
  padding: "0 2px",
  minWidth: 0,
};

const inputStyle: React.CSSProperties = {
  flex: 1,
  background: "transparent",
  border: "none",
  color: "var(--text)",
  fontSize: 12,
  padding: "4px 6px",
  outline: "none",
  minWidth: 0,
};

const toggleBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 20,
  height: 20,
  borderRadius: 3,
  color: "var(--muted)",
  cursor: "pointer",
  flexShrink: 0,
};

const iconBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 22,
  height: 22,
  borderRadius: 4,
  color: "var(--text)",
  cursor: "pointer",
  flexShrink: 0,
};

const actionBtnStyle: React.CSSProperties = {
  background: "var(--overlay)",
  color: "var(--text)",
  fontSize: 11,
  fontWeight: 600,
  padding: "4px 8px",
  borderRadius: 4,
  cursor: "pointer",
};

const matchCountStyle: React.CSSProperties = {
  fontSize: 11,
  color: "var(--muted)",
  width: 65,
  textAlign: "center",
  flexShrink: 0,
  whiteSpace: "nowrap",
  overflow: "hidden",
};

const footerStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  fontSize: 10,
  color: "var(--muted)",
  padding: "2px 4px 0",
  marginTop: 2,
};
