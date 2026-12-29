import { useState, useEffect, useCallback, useRef } from "react";
import { Sparkles, Expand, PenLine, Loader2, MessageSquareText, ChevronDown, Wand2, Hash } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { streamChat } from "@/lib/aiClient";
import { buildGuardedTemplateMessages, type TemplateContext } from "@/lib/aiTemplates";
import { stripRemoteMarkdownImages } from "@/lib/security";
import { getActiveEditorView } from "./editorViewRef";
import { captureActiveSelection } from "@/lib/activeSelection";

interface AIFloatingToolbarProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
}

interface SelectionInfo {
  text: string;
  rect: DOMRect;
}

export default function AIFloatingToolbar({ containerRef }: AIFloatingToolbarProps) {
  const { aiToolSummarize, aiToolExpand, aiToolRewrite, aiToolTags, inlineAI, aiPromptPresets } = useStore(useShallow((s) => ({
    aiToolSummarize: s.aiToolSummarize,
    aiToolTags: s.aiToolTags,
    aiToolExpand: s.aiToolExpand,
    aiToolRewrite: s.aiToolRewrite,
    inlineAI: s.inlineAI,
    aiPromptPresets: s.aiPromptPresets,
  })));
  const [selection, setSelection] = useState<SelectionInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [showCustomPrompt, setShowCustomPrompt] = useState(false);
  const [customPrompt, setCustomPrompt] = useState("");
  const [showPresets, setShowPresets] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);
  const loadingRectRef = useRef<DOMRect | null>(null);
  const capturedSelectionRef = useRef<ReturnType<typeof captureActiveSelection>>(null);
  const keepOpenRef = useRef(false);

  const hasAnyTool = aiToolSummarize || aiToolExpand || aiToolRewrite || aiToolTags || aiPromptPresets.length > 0;

  useEffect(() => {
    keepOpenRef.current = showCustomPrompt || showPresets;
  }, [showCustomPrompt, showPresets]);

  const checkSelection = useCallback(() => {
    if (keepOpenRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      setSelection(null);
      setShowCustomPrompt(false);
      setShowPresets(false);
      return;
    }
    const container = containerRef.current;
    if (!container) return;
    const anchor = sel.anchorNode;
    if (!anchor || !container.contains(anchor)) {
      setSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    setSelection({ text: sel.toString().trim(), rect });
  }, [containerRef]);

  useEffect(() => {
    document.addEventListener("selectionchange", checkSelection);
    return () => document.removeEventListener("selectionchange", checkSelection);
  }, [checkSelection]);

  useEffect(() => {
    if (!showCustomPrompt && !showPresets) return;
    const handleOutside = (e: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        keepOpenRef.current = false;
        setShowCustomPrompt(false);
        setShowPresets(false);
        setSelection(null);
        capturedSelectionRef.current = null;
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        keepOpenRef.current = false;
        setShowCustomPrompt(false);
        setShowPresets(false);
        setCustomPrompt("");
      }
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [showCustomPrompt, showPresets]);

  useEffect(() => {
    if (showCustomPrompt && customInputRef.current) {
      customInputRef.current.focus();
    }
  }, [showCustomPrompt]);

  // "replace" swaps the selection for the model's text; "tags" keeps the
  // selection and appends the suggested #tags after it.
  const runAI = useCallback(async (promptTemplate: string, mode: "replace" | "tags" = "replace") => {
    if (!selection) return;
    const captured = capturedSelectionRef.current ?? captureActiveSelection();
    capturedSelectionRef.current = null;
    keepOpenRef.current = false;
    loadingRectRef.current = selection.rect;
    setLoading(true);
    setShowCustomPrompt(false);
    setShowPresets(false);

    const activeNote = useStore
      .getState()
      .notes.find((n) => n.id === (useStore.getState().activeTabId ?? useStore.getState().activeNoteId));
    const context: TemplateContext = {
      selection: captured?.text ?? selection.text,
      title: activeNote?.title,
      filename: activeNote?.path,
    };
    const messages = buildGuardedTemplateMessages(promptTemplate, context);

    try {
      let result = "";
      for await (const chunk of streamChat(inlineAI, messages)) {
        result += chunk;
      }
      result = stripRemoteMarkdownImages(result);

      if (captured) {
        if (mode === "tags") {
          const tags = parseSuggestedTags(result);
          if (tags.length > 0) captured.appendAfter(" " + tags.map((t) => "#" + t).join(" "));
        } else {
          captured.replace(result);
        }
      } else {
        const view = getActiveEditorView();
        if (view && mode === "tags") {
          const tags = parseSuggestedTags(result);
          if (tags.length > 0) {
            const { to } = view.state.selection;
            view.dispatch(view.state.tr.insertText(" " + tags.map((t) => "#" + t).join(" "), to));
            view.focus();
          }
        } else if (view) {
          const { from, to } = view.state.selection;
          view.dispatch(view.state.tr.replaceWith(from, to, view.state.schema.text(result)));
          view.focus();
        }
      }
      setSelection(null);
    } catch (err) {
      console.error("AI inline tool error:", err);
    } finally {
      setLoading(false);
      loadingRectRef.current = null;
      setCustomPrompt("");
    }
  }, [selection, inlineAI]);

  const handleCustomSubmit = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    if (customPrompt.trim()) {
      runAI(customPrompt.trim());
    }
  }, [customPrompt, runAI]);

  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const clampLeft = (x: number, approxWidth: number) => Math.max(8, Math.min(x, Math.max(8, vw - approxWidth - 8)));

  if (!hasAnyTool || !selection || loading) {
    if (loading) {
      const rect = loadingRectRef.current ?? selection?.rect;
      const loadTop = rect ? (rect.top - 36 < 8 ? rect.bottom + 8 : rect.top - 36) : 8;
      const loadLeft = clampLeft(rect?.left ?? 8, 120);
      return (
        <div
          style={{
            ...toolbarStyle,
            top: loadTop,
            left: loadLeft,
          }}
        >
          <Loader2 size={12} style={{ animation: "spin 1s linear infinite" }} color="var(--mauve)" />
          <span style={{ fontSize: 10, color: "var(--muted)" }}>Thinking...</span>
        </div>
      );
    }
    return null;
  }

  const pinnedPresets = aiPromptPresets.filter((p) => p.pinned);
  const neededHeight = showCustomPrompt ? 76 : 42;
  const rawTop = selection.rect.top - neededHeight;
  const top = rawTop < 8 ? Math.min(selection.rect.bottom + 8, (typeof window !== "undefined" ? window.innerHeight : 768) - neededHeight - 8) : rawTop;
  const left = clampLeft(selection.rect.left, showCustomPrompt ? 340 : 300);

  return (
    <div
      ref={toolbarRef}
      onMouseDown={(e) => {
        // Keep the editor selection alive when clicking toolbar buttons;
        // allow normal focus when clicking the custom prompt <input>.
        if ((e.target as HTMLElement).tagName !== "INPUT") {
          e.preventDefault();
        }
      }}
      style={{ ...toolbarStyle, top, left, flexDirection: "column", alignItems: "flex-start", maxWidth: "calc(100vw - 16px)" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
        {aiToolSummarize && (
          <button type="button" onClick={() => runAI("Summarize the following text concisely:\n\n{{selection}}")} style={btnStyle} title="Summarize">
            <Sparkles size={12} /> Summarize
          </button>
        )}
        {aiToolExpand && (
          <button type="button" onClick={() => runAI("Expand and elaborate on the following text while keeping the same style:\n\n{{selection}}")} style={btnStyle} title="Expand">
            <Expand size={12} /> Expand
          </button>
        )}
        {aiToolRewrite && (
          <button type="button" onClick={() => runAI("Rewrite the following text to improve clarity and flow while preserving the meaning:\n\n{{selection}}")} style={btnStyle} title="Rewrite">
            <PenLine size={12} /> Rewrite
          </button>
        )}
        {aiToolTags && (
          <button
            type="button"
            onClick={() => runAI("Suggest 3 to 5 short topic tags for the following text. Reply with only the tags, comma-separated, no # signs, lowercase, use hyphens instead of spaces:\n\n{{selection}}", "tags")}
            style={btnStyle}
            title="Suggest tags (added after the selection)"
          >
            <Hash size={12} /> Tags
          </button>
        )}
        {pinnedPresets.map((preset) => (
          <button
            type="button"
            key={preset.id}
            onClick={() => runAI(preset.prompt)}
            style={btnStyle}
            title={`${preset.name} (pinned)`}
          >
            {preset.icon && <span>{preset.icon}</span>}
            {preset.name}
          </button>
        ))}
        {aiPromptPresets.length > 0 && (
          <div style={{ position: "relative" }}>
            <button
              type="button"
              onClick={() => {
                if (!showPresets) capturedSelectionRef.current = captureActiveSelection();
                setShowPresets(!showPresets);
                setShowCustomPrompt(false);
              }}
              style={btnStyle}
              title="AI Presets"
            >
              <Wand2 size={12} /> Presets <ChevronDown size={10} />
            </button>
            {showPresets && (
              <div style={dropdownStyle}>
                {aiPromptPresets.map((preset) => (
                  <button
                    type="button"
                    key={preset.id}
                    onClick={() => runAI(preset.prompt)}
                    style={dropdownItemStyle}
                    title={preset.prompt.slice(0, 50) + "..."}
                  >
                    {preset.pinned ? "📌 " : ""}{preset.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <button
          type="button"
          onClick={() => {
            if (!showCustomPrompt) {
              capturedSelectionRef.current = captureActiveSelection();
              keepOpenRef.current = true;
            }
            setShowCustomPrompt(!showCustomPrompt);
            setShowPresets(false);
          }}
          style={btnStyle}
          title="Custom prompt"
        >
          <MessageSquareText size={12} />
        </button>
      </div>
      {showCustomPrompt && (
        <form onSubmit={handleCustomSubmit} style={{ display: "flex", gap: 4, marginTop: 4, width: "100%" }}>
          <input
            ref={customInputRef}
            type="text"
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            placeholder="Enter prompt (use {{selection}}, {{title}}, {{date}})..."
            style={customInputStyle}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setShowCustomPrompt(false);
                setCustomPrompt("");
              }
            }}
          />
          <button type="submit" style={{ ...btnStyle, background: "var(--mauve)", color: "var(--bg)" }} disabled={!customPrompt.trim()}>
            Send
          </button>
        </form>
      )}
    </div>
  );
}

const toolbarStyle: React.CSSProperties = {
  position: "fixed",
  zIndex: 200,
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  gap: 2,
  padding: "4px 6px",
  background: "var(--surface)",
  border: "1px solid var(--overlay)",
  borderRadius: 8,
  boxShadow: "0 4px 12px rgba(0,0,0,0.25)",
};

const btnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  padding: "4px 8px",
  borderRadius: 4,
  cursor: "pointer",
  fontSize: 10,
  fontWeight: 500,
  color: "var(--text)",
  background: "transparent",
  border: "none",
  whiteSpace: "nowrap",
};

const customInputStyle: React.CSSProperties = {
  flex: 1,
  padding: "4px 8px",
  borderRadius: 4,
  fontSize: 10,
  color: "var(--text)",
  background: "var(--overlay)",
  border: "1px solid var(--overlay)",
  outline: "none",
};

const dropdownStyle: React.CSSProperties = {
  position: "absolute",
  top: "100%",
  left: 0,
  marginTop: 2,
  background: "var(--surface)",
  border: "1px solid var(--overlay)",
  borderRadius: 6,
  boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
  zIndex: 201,
  minWidth: 150,
  overflow: "hidden",
};

const dropdownItemStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  padding: "6px 10px",
  textAlign: "left",
  fontSize: 11,
  color: "var(--text)",
  background: "transparent",
  border: "none",
  cursor: "pointer",
  transition: "background 0.1s",
};

/** "Rust, web dev, #async" → ["rust", "web-dev", "async"]; max 5, de-duplicated. */
export function parseSuggestedTags(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(/[,\n]+/)) {
    const t = part.trim().replace(/^[-*\d.)\s]+/, "").replace(/^#/, "").toLowerCase()
      .replace(/\s+/g, "-").replace(/[^\p{L}\p{N}_/-]/gu, "");
    if (t && !/^\d+$/.test(t) && !out.includes(t)) out.push(t);
    if (out.length >= 5) break;
  }
  return out;
}
