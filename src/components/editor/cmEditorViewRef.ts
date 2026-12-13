/**
 * Shared module-level ref for the active CodeMirror EditorView (Source mode).
 * Mirrors editorViewRef.ts but for CM6 — lets FindBar search and navigate
 * without prop-drilling.
 */
import type { EditorView } from "@codemirror/view";

let activeCmEditorView: EditorView | null = null;

export function getActiveCmEditorView(): EditorView | null {
  return activeCmEditorView;
}

export function setActiveCmEditorView(view: EditorView | null): void {
  activeCmEditorView = view;
}

// Per-note cursor offset for Source mode. Saved on unmount, restored on mount
// so switching Edit→Source→Edit→Source doesn't lose your position.
const sourceCursorOffsets = new Map<string, number>();

export function saveSourceCursor(noteId: string, offset: number): void {
  sourceCursorOffsets.set(noteId, offset);
}

export function restoreSourceCursor(noteId: string): number | undefined {
  return sourceCursorOffsets.get(noteId);
}

const noteCmEditorViews = new Map<string, Set<EditorView>>();

export function registerCmEditorViewForNote(noteId: string, view: EditorView): void {
  let set = noteCmEditorViews.get(noteId);
  if (!set) {
    set = new Set();
    noteCmEditorViews.set(noteId, set);
  }
  set.add(view);
}

export function unregisterCmEditorViewForNote(noteId: string, view: EditorView): void {
  const set = noteCmEditorViews.get(noteId);
  if (!set) return;
  set.delete(view);
  if (set.size === 0) noteCmEditorViews.delete(noteId);
}

export function getCmEditorViewForNote(noteId: string): EditorView | null {
  const set = noteCmEditorViews.get(noteId);
  if (!set || set.size === 0) return null;
  if (activeCmEditorView && set.has(activeCmEditorView)) return activeCmEditorView;
  for (const v of set) return v;
  return null;
}
