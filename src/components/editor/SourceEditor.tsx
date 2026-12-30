/**
 * SourceEditor — CodeMirror 6 editor for source/markdown editing mode.
 * Identical to VimEditor but without the vim() extension.
 * Replaces the raw <textarea> that was previously used in source mode.
 */
import { useEffect, useRef } from "react";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { EditorState, EditorSelection, Compartment } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { LanguageDescription, syntaxHighlighting, defaultHighlightStyle, indentUnit } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { defaultKeymap, historyKeymap, history, indentWithTab } from "@codemirror/commands";
import { isMarkdownFile } from "@/lib/fileTypes";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { advancedTablesExtension } from "./advancedTablesExtension";
import {
  setActiveCmEditorView,
  getActiveCmEditorView,
  saveSourceCursor,
  restoreSourceCursor,
  registerCmEditorViewForNote,
  unregisterCmEditorViewForNote,
} from "./cmEditorViewRef";
import { saveNoteViewport, getNoteViewport, scheduleScrollRestore } from "@/lib/noteViewport";
import { useCodeMirrorContextMenu, wrapCmSelection } from "./CodeMirrorContextMenu";

interface SourceEditorProps {
  noteId: string;
  content: string;
  onChange: (content: string) => void;
}

const sourceTheme = EditorView.theme({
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
}, { dark: true });

export default function SourceEditor({ noteId, content, onChange }: SourceEditorProps) {
  const { showLineNumbers, tabSize, wordWrap, spellCheck } = useStore(useShallow((s) => ({
    showLineNumbers: s.showLineNumbers, tabSize: s.tabSize, wordWrap: s.wordWrap, spellCheck: s.spellCheck,
  })));
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const noteIdRef = useRef(noteId);
  noteIdRef.current = noteId;
  const onChangeRef = useRef(onChange);
  const lastExternalContent = useRef(content);
  const lineNumCompartment = useRef(new Compartment());
  const tabSizeCompartment = useRef(new Compartment());
  const wrapCompartment = useRef(new Compartment());
  const spellCompartment = useRef(new Compartment());

  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    registerCmEditorViewForNote(noteId, view);
    return () => { unregisterCmEditorViewForNote(noteId, view); };
  }, [noteId]);

  useEffect(() => {
    if (!containerRef.current) return;

    // List continuation, table keys and ** wrapping belong to notes only.
    const isMarkdown = isMarkdownFile(noteId);
    const languageCompartment = new Compartment();
    const exts = [
      history(),
      highlightActiveLine(),
      languageCompartment.of(isMarkdown ? markdown({ base: markdownLanguage, codeLanguages: languages }) : []),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      sourceTheme,
      isMarkdown ? advancedTablesExtension : [],
      // searchKeymap omitted: Ctrl+F is handled by GrimoireEditor's FindBar
      // The shortcuts the context menu shows for these.
      keymap.of(!isMarkdown ? [] : [
        { key: "Mod-b", run: (v) => { wrapCmSelection(v, "**"); return true; } },
        { key: "Mod-i", run: (v) => { wrapCmSelection(v, "*"); return true; } },
        { key: "Mod-k", run: (v) => { wrapCmSelection(v, "[[", "]]"); return true; } },
      ]),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      wrapCompartment.current.of(wordWrap ? EditorView.lineWrapping : []),
      spellCompartment.current.of(EditorView.contentAttributes.of({ spellcheck: String(spellCheck), autocorrect: spellCheck ? "on" : "off", autocapitalize: spellCheck ? "sentences" : "off" })),
      tabSizeCompartment.current.of([
        EditorState.tabSize.of(tabSize || 4),
        indentUnit.of(" ".repeat(tabSize || 4)),
      ]),
      lineNumCompartment.current.of(showLineNumbers !== false ? lineNumbers() : []),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const text = update.state.doc.toString();
          lastExternalContent.current = text;
          onChangeRef.current(text);
        }
      }),
    ];

    const view = new EditorView({
      state: EditorState.create({
        doc: content,
        extensions: exts,
      }),
      parent: containerRef.current,
    });

    if (!isMarkdown) {
      const language = LanguageDescription.matchFilename(languages, noteId.split("/").pop() ?? "");
      language?.load()
        .then((support) => {
          if (viewRef.current === view) view.dispatch({ effects: languageCompartment.reconfigure(support) });
        })
        .catch(console.error);
    }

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
          console.error("Grimoire: Source mode paste failed:", err);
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

    // Restore cursor & scroll position from previous session on this note
    const { pendingScrollNoteId, pendingScrollLine } = useStore.getState();
    const hasPendingJump = pendingScrollNoteId === noteId && pendingScrollLine != null;
    const savedViewport = !hasPendingJump ? getNoteViewport(noteId) : undefined;
    const savedOffset = savedViewport?.cursorPos ?? restoreSourceCursor(noteId);
    let cancelRestore: (() => void) | null = null;
    if (!hasPendingJump) {
      if (savedViewport && savedViewport.scrollTop > 0) {
        cancelRestore = scheduleScrollRestore(view.scrollDOM, {
          targetScrollTop: savedViewport.scrollTop,
          onReady: () => {
            if (savedOffset !== undefined && savedOffset <= view.state.doc.length) {
              view.dispatch({ selection: EditorSelection.cursor(savedOffset) });
            }
          },
        });
      } else if (savedOffset !== undefined && savedOffset <= content.length) {
        requestAnimationFrame(() => {
          view.dispatch({ selection: EditorSelection.cursor(savedOffset), scrollIntoView: true });
        });
      }
    }

    return () => {
      cancelRestore?.();
      view.scrollDOM.removeEventListener("scroll", onScroll);
      view.dom.removeEventListener("paste", onPaste);
      view.dom.removeEventListener("focusin", onFocusIn);
      const anchor = view.state.selection.main.anchor;
      saveSourceCursor(noteIdRef.current, anchor);
      saveNoteViewport(noteIdRef.current, {
        scrollTop: view.scrollDOM.scrollTop > 0 ? view.scrollDOM.scrollTop : lastScrollTop,
        cursorPos: anchor,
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
        lineNumCompartment.current.reconfigure(showLineNumbers !== false ? lineNumbers() : []),
        tabSizeCompartment.current.reconfigure([
          EditorState.tabSize.of(tabSize || 4),
          indentUnit.of(" ".repeat(tabSize || 4)),
        ]),
        wrapCompartment.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
        spellCompartment.current.reconfigure(EditorView.contentAttributes.of({ spellcheck: String(spellCheck), autocorrect: spellCheck ? "on" : "off", autocapitalize: spellCheck ? "sentences" : "off" })),
      ],
    });
  }, [showLineNumbers, tabSize, wordWrap, spellCheck]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    // CURSOR-JUMP REGRESSION GUARD: while the editor is focused, IT is the
    // source of truth. The `content` prop is the store's committed value, which
    // lags the live doc by the 50ms setNoteContent debounce — so applying it
    // here mid-type replaces the whole doc with a STALE echo, jumping the cursor
    // to the boundary AND dropping the keystrokes typed during the lag (verified
    // data loss). Genuine external changes (disk/sync/version-restore) to the
    // active note arrive via a full remount (the editor `key` includes
    // externalVersions), not this effect, so nothing is missed by skipping.
    if (view.hasFocus) return;
    const current = view.state.doc.toString();
    if (current !== content && content !== lastExternalContent.current) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: content },
      });
      lastExternalContent.current = content;
    }
  }, [content, noteId]);

  // Consume pendingScrollLine (search / heading / block jumps) in Source mode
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

  const { onContextMenu, menuElement } = useCodeMirrorContextMenu(viewRef, noteId);

  return (
    <>
      <div
        ref={containerRef}
        onContextMenu={onContextMenu}
        style={{ flex: 1, height: "100%", overflowY: "auto", overflowX: "clip" }}
      />
      {menuElement}
    </>
  );
}
