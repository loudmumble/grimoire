/**
 * Unified editor selection capture & safe replacement for WYSIWYG (ProseMirror)
 * and Source / Vim (CodeMirror 6) modes.
 *
 * Includes stale-range guards so async AI streaming never crashes or corrupts
 * the wrong note if the user edits or switches notes mid-stream.
 */

import { useStore } from "@/store";
import { getActiveEditorView } from "@/components/editor/editorViewRef";
import { getActiveCmEditorView } from "@/components/editor/cmEditorViewRef";

export interface CapturedSelection {
  text: string;
  noteId: string | null;
  replace: (newText: string) => boolean;
  appendAfter: (suffix: string) => boolean;
}

export function captureActiveSelection(): CapturedSelection | null {
  const st = useStore.getState();
  const noteId = st.activeTabId ?? st.activeNoteId ?? null;

  // Source / Vim mode (CodeMirror 6)
  if (st.vimMode || st.editorMode === "source") {
    const cm = getActiveCmEditorView();
    if (!cm) return null;
    const { from, to } = cm.state.selection.main;
    if (from === to) return null;
    const text = cm.state.sliceDoc(from, to);
    return {
      text,
      noteId,
      replace(newText: string) {
        const curId = useStore.getState().activeTabId ?? useStore.getState().activeNoteId ?? null;
        if (curId !== noteId) return false;
        const len = cm.state.doc.length;
        const safeFrom = Math.min(from, len);
        const safeTo = Math.min(to, len);
        cm.dispatch({
          changes: { from: safeFrom, to: safeTo, insert: newText },
          selection: { anchor: safeFrom + newText.length },
        });
        cm.focus();
        return true;
      },
      appendAfter(suffix: string) {
        const curId = useStore.getState().activeTabId ?? useStore.getState().activeNoteId ?? null;
        if (curId !== noteId) return false;
        const safeTo = Math.min(to, cm.state.doc.length);
        cm.dispatch({
          changes: { from: safeTo, to: safeTo, insert: suffix },
          selection: { anchor: safeTo + suffix.length },
        });
        cm.focus();
        return true;
      },
    };
  }

  // WYSIWYG mode (ProseMirror / Milkdown)
  const view = getActiveEditorView();
  if (!view) return null;
  const { from, to } = view.state.selection;
  if (from === to) return null;
  const text = view.state.doc.textBetween(from, to, " ", " ");
  return {
    text,
    noteId,
    replace(newText: string) {
      const curId = useStore.getState().activeTabId ?? useStore.getState().activeNoteId ?? null;
      if (curId !== noteId) return false;
      const maxPos = view.state.doc.content.size;
      const safeFrom = Math.max(0, Math.min(from, maxPos));
      const safeTo = Math.max(safeFrom, Math.min(to, maxPos));
      view.dispatch(view.state.tr.replaceWith(safeFrom, safeTo, view.state.schema.text(newText)));
      view.focus();
      return true;
    },
    appendAfter(suffix: string) {
      const curId = useStore.getState().activeTabId ?? useStore.getState().activeNoteId ?? null;
      if (curId !== noteId) return false;
      const safeTo = Math.max(0, Math.min(to, view.state.doc.content.size));
      view.dispatch(view.state.tr.insertText(suffix, safeTo));
      view.focus();
      return true;
    },
  };
}
