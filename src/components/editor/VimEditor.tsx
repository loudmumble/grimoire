/**
 * VimEditor — CodeMirror 6 editor with full Vim emulation.
 * Shown when vimMode is enabled; replaces the Milkdown WYSIWYG editor.
 */
import { useEffect, useRef, useCallback } from "react";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { EditorState, EditorSelection, Compartment } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting, defaultHighlightStyle, indentUnit } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { defaultKeymap, historyKeymap, history, indentWithTab } from "@codemirror/commands";
import { searchKeymap, search } from "@codemirror/search";
import { vim } from "@replit/codemirror-vim";
import MarkdownPreview from "./MarkdownPreview";
import { useStore } from "@/store";
import { X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { advancedTablesExtension } from "./advancedTablesExtension";
import {
  setActiveCmEditorView,
  getActiveCmEditorView,
  registerCmEditorViewForNote,
  unregisterCmEditorViewForNote,
} from "./cmEditorViewRef";
import { saveNoteViewport, getNoteViewport, scheduleScrollRestore } from "@/lib/noteViewport";
import { useCodeMirrorContextMenu } from "./CodeMirrorContextMenu";

interface VimEditorProps {
  noteId: string;
  content: string;
  onChange: (content: string) => void;
}

// ─── Catppuccin Mocha theme ───────────────────────────────────────────────────

const catppuccinTheme = EditorView.theme({
  "&": {
    height: "100%",
    background: "var(--bg)",
    color: "var(--text)",
    fontFamily: "var(--editor-font-family, 'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace)",
    fontSize: "var(--editor-font-size, 15px)",
    lineHeight: "var(--editor-line-height, 1.65)",
  },
  ".cm-content": {
    padding: "16px var(--editor-padding, 40px)",
    caretColor: "var(--text)",
    maxWidth: "var(--readable-max-width, 100%)",
    margin: "0 auto",
  },
  ".cm-cursor": { borderLeftColor: "var(--text)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-cursor": { borderLeftColor: "var(--accent, var(--mauve))" },
  ".cm-activeLine": { background: "var(--surface)" },
  ".cm-gutters": {
    background: "var(--bg)", color: "var(--muted)",
    border: "none", paddingRight: "8px",
  },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "28px", textAlign: "right" },
  ".cm-selectionBackground, ::selection": { background: "rgba(var(--accent-rgb), 0.2) !important" },
  // Vim mode command line
  ".cm-vim-panel": {
    background: "var(--surface)", color: "var(--text)",
    borderTop: "1px solid var(--overlay)", padding: "2px 8px",
    fontFamily: "monospace", fontSize: 12,
  },
  ".cm-vim-panel input": { background: "transparent", color: "var(--text)", outline: "none" },
}, { dark: true });

export default function VimEditor({ noteId, content, onChange }: VimEditorProps) {
  const { showPreview, openNoteRespectingSetting, wordWrap, spellCheck, tabSize, showLineNumbers } = useStore(useShallow((s) => ({
    showPreview: s.showPreview, openNoteRespectingSetting: s.openNoteRespectingSetting, wordWrap: s.wordWrap,
    spellCheck: s.spellCheck, tabSize: s.tabSize, showLineNumbers: s.showLineNumbers,
  })));
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const noteIdRef = useRef(noteId);
  noteIdRef.current = noteId;
  const onChangeRef = useRef(onChange);
  const lastExternalContent = useRef(content);
  const wrapCompartment = useRef(new Compartment());
  const spellCompartment = useRef(new Compartment());
  const tabSizeCompartment = useRef(new Compartment());
  const lineNumCompartment = useRef(new Compartment());

  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    registerCmEditorViewForNote(noteId, view);
    return () => { unregisterCmEditorViewForNote(noteId, view); };
  }, [noteId]);

  // Mount editor once
  useEffect(() => {
    if (!containerRef.current) return;

    const view = new EditorView({
      state: EditorState.create({
        doc: content,
        extensions: [
          vim(),
          history(),
          lineNumCompartment.current.of(showLineNumbers !== false ? lineNumbers() : []),
          highlightActiveLine(),
          search({ top: true }),
          markdown({ base: markdownLanguage, codeLanguages: languages }),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          catppuccinTheme,
          advancedTablesExtension,
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
          wrapCompartment.current.of(wordWrap ? EditorView.lineWrapping : []),
          spellCompartment.current.of(EditorView.contentAttributes.of({ spellcheck: String(spellCheck), autocorrect: spellCheck ? "on" : "off", autocapitalize: spellCheck ? "sentences" : "off" })),
          tabSizeCompartment.current.of([
            EditorState.tabSize.of(tabSize || 4),
            indentUnit.of(" ".repeat(tabSize || 4)),
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              const text = update.state.doc.toString();
              lastExternalContent.current = text;
              onChangeRef.current(text);
            }
          }),
        ],
      }),
      parent: containerRef.current,
    });

    // Add image paste handler — preventDefault must run synchronously before any await
    const onPaste = (event: ClipboardEvent) => {
      const clipData = event.clipboardData;
      if (!clipData) return;
      const hasImage = Array.from(clipData.items).some((item) => item.type.startsWith("image/"));
      if (!hasImage) return;
      const vaultPath = useStore.getState().vaultPath;
      if (!vaultPath) return;

      event.preventDefault();
      const imageItem = Array.from(clipData.items).find((item) => item.type.startsWith("image/"));
      const syncBlob = imageItem?.getAsFile() ?? null;
      void (async () => {
        try {
          const { extractClipboardImage, saveImageToVault } = await import("./clipboardImagePlugin");
          const blob = syncBlob ?? (await extractClipboardImage(clipData));
          if (!blob) return;
          const text = await saveImageToVault(blob, vaultPath);
          const { state, dispatch } = view;
          const tr = state.update({
            changes: { from: state.selection.main.from, insert: text },
            selection: { anchor: state.selection.main.from + text.length },
            scrollIntoView: true,
          });
          dispatch(tr);
          view.focus();
        } catch (err) {
          console.error("Grimoire: Vim mode paste failed:", err);
        }
      })();
    };
    view.dom.addEventListener("paste", onPaste);

    const onFocusIn = () => { setActiveCmEditorView(view); };
    view.dom.addEventListener("focusin", onFocusIn);

    viewRef.current = view;
    setActiveCmEditorView(view);
    registerCmEditorViewForNote(noteIdRef.current, view);

    let lastScrollTop = view.scrollDOM.scrollTop;
    const onScroll = () => {
      lastScrollTop = view.scrollDOM.scrollTop;
      saveNoteViewport(noteIdRef.current, { scrollTop: lastScrollTop });
    };
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });

    const { pendingScrollNoteId, pendingScrollLine } = useStore.getState();
    const hasPendingJump = pendingScrollNoteId === noteId && pendingScrollLine != null;
    const savedViewport = !hasPendingJump ? getNoteViewport(noteId) : undefined;
    let cancelRestore: (() => void) | null = null;
    if (savedViewport && (savedViewport.scrollTop > 0 || savedViewport.cursorPos !== undefined)) {
      cancelRestore = scheduleScrollRestore(view.scrollDOM, {
        targetScrollTop: savedViewport.scrollTop,
        onReady: () => {
          if (savedViewport.cursorPos !== undefined) {
            const clamped = Math.min(savedViewport.cursorPos, view.state.doc.length);
            view.dispatch({ selection: EditorSelection.cursor(clamped) });
          }
        },
      });
    }

    return () => {
      cancelRestore?.();
      view.scrollDOM.removeEventListener("scroll", onScroll);
      view.dom.removeEventListener("paste", onPaste);
      view.dom.removeEventListener("focusin", onFocusIn);
      saveNoteViewport(noteIdRef.current, {
        scrollTop: view.scrollDOM.scrollTop > 0 ? view.scrollDOM.scrollTop : lastScrollTop,
        cursorPos: view.state.selection.main.anchor,
      });
      unregisterCmEditorViewForNote(noteIdRef.current, view);
      if (getActiveCmEditorView() === view) setActiveCmEditorView(null);
      view.destroy();
      viewRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Update settings via compartments — preserves undo history
  useEffect(() => {
    if (!viewRef.current) return;
    viewRef.current.dispatch({
      effects: [
        wrapCompartment.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
        spellCompartment.current.reconfigure(EditorView.contentAttributes.of({ spellcheck: String(spellCheck), autocorrect: spellCheck ? "on" : "off", autocapitalize: spellCheck ? "sentences" : "off" })),
        tabSizeCompartment.current.reconfigure([
          EditorState.tabSize.of(tabSize || 4),
          indentUnit.of(" ".repeat(tabSize || 4)),
        ]),
        lineNumCompartment.current.reconfigure(showLineNumbers !== false ? lineNumbers() : []),
      ],
    });
  }, [wordWrap, spellCheck, tabSize, showLineNumbers]);

  // Sync content from parent only when it changes externally (e.g. note switch)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    // CURSOR-JUMP REGRESSION GUARD (see SourceEditor for the full rationale):
    // a focused editor is authoritative; the `content` prop lags the live doc by
    // the 50ms setNoteContent debounce, so applying it mid-type would replace
    // the doc with a stale echo — jumping the cursor and dropping keystrokes.
    // True external changes remount via the editor `key` (externalVersions).
    if (view.hasFocus) return;
    const current = view.state.doc.toString();
    if (current !== content && content !== lastExternalContent.current) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: content },
      });
      lastExternalContent.current = content;
    }
  }, [content, noteId]);

  // Consume pendingScrollLine (search / heading / block jumps) in Vim mode
  const pendingScrollNoteId = useStore((s) => s.pendingScrollNoteId);
  const pendingScrollLine = useStore((s) => s.pendingScrollLine);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || pendingScrollLine == null || pendingScrollNoteId !== noteId) return;
    useStore.setState({ pendingScrollLine: null, pendingScrollNoteId: null });
    const targetLine = Math.max(1, Math.min(pendingScrollLine, view.state.doc.lines));
    const lineInfo = view.state.doc.line(targetLine);
    requestAnimationFrame(() => {
      if (viewRef.current !== view) return;
      view.dispatch({
        selection: EditorSelection.cursor(lineInfo.from),
        scrollIntoView: true,
      });
      view.focus();
    });
  }, [noteId, pendingScrollNoteId, pendingScrollLine]);

  const handleWikilinkClick = useCallback(
    (id: string) => openNoteRespectingSetting(id),
    [openNoteRespectingSetting]
  );

  const { onContextMenu, menuElement } = useCodeMirrorContextMenu(viewRef, noteId, { vim: true });

  return (
    <div style={{ display: "flex", height: "100%", overflow: "hidden", overflowX: "clip" }}>
      <div
        ref={containerRef}
        onContextMenu={onContextMenu}
        // Vim takes Ctrl+P ("up") and stops the event, so the command palette
        // could not be opened and its text was run as Vim commands instead.
        onKeyDownCapture={(e) => {
          const parts = [e.ctrlKey || e.metaKey ? "Ctrl" : "", e.shiftKey ? "Shift" : "", e.altKey ? "Alt" : "",
            e.key.length === 1 ? e.key.toUpperCase() : e.key].filter(Boolean);
          const { hotkeys, setCommandPaletteOpen } = useStore.getState();
          if (parts.length > 1 && hotkeys.find((h) => h.id === "command-palette")?.binding === parts.join("+")) {
            e.preventDefault();
            e.stopPropagation();
            setCommandPaletteOpen(true);
          }
        }}
        style={{
          flex: 1,
          minWidth: 0,
          overflowY: "auto",
          overflowX: "clip",
          background: "var(--bg)",
          borderRight: showPreview ? "1px solid var(--overlay)" : "none",
        }}
      />
      {menuElement}
      {showPreview && (
        <div style={{ flex: 1, minWidth: 0, position: "relative", display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <button
            type="button"
            onClick={() => useStore.getState().setShowPreview(false)}
            style={{
              position: "absolute",
              top: 8,
              right: 12,
              zIndex: 10,
              background: "var(--surface0, var(--surface))",
              border: "1px solid var(--overlay)",
              borderRadius: "4px",
              padding: "4px",
              cursor: "pointer",
              color: "var(--subtext0, var(--muted))",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
            title="Close preview"
          >
            <X size={14} />
          </button>
          <div style={{ flex: 1, overflowY: "auto", overflowX: "clip", background: "var(--bg)" }}>
            <MarkdownPreview noteId={noteId} content={content.replace(/^---[\s\S]*?---\r?\n/, "")} onWikilinkClick={handleWikilinkClick} />
          </div>
        </div>
      )}
    </div>
  );
}
