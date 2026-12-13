/**
 * Shared module-level ref for the active ProseMirror EditorView.
 * Extracted to break circular dependency between GrimoireEditor and AIFloatingToolbar.
 */
import type { EditorView } from "@milkdown/prose/view";

let activeEditorView: EditorView | null = null;

export function getActiveEditorView(): EditorView | null {
  return activeEditorView;
}

export function setActiveEditorView(view: EditorView | null): void {
  activeEditorView = view;
}

/**
 * Synchronous serializer for the active Milkdown editor's full note content
 * (frontmatter + markdown). Milkdown's markdownUpdated listener is debounced
 * 200ms, so plugins that mutate the document and then navigate away (e.g.
 * Excalidraw wikilink insertion) must serialize on demand or the change is
 * lost when the editor unmounts before the debounce fires.
 */
let activeMarkdownGetter: (() => string) | null = null;

export function getActiveMarkdown(): string | null {
  try {
    return activeMarkdownGetter?.() ?? null;
  } catch {
    return null;
  }
}

export function setActiveMarkdownGetter(fn: (() => string) | null): void {
  activeMarkdownGetter = fn;
}

/**
 * Per-note serializers. With split panes TWO Milkdown editors are live at once,
 * so the focus-following getActiveMarkdown() above is ambiguous when a caller
 * needs a SPECIFIC note's content (e.g. flushing the outgoing note on a mode
 * switch, or saving every open note on window close). Keying by noteId pulls
 * the exact note's un-debounced doc (Milkdown's markdownUpdated is debounced
 * 200ms) regardless of which pane currently has focus.
 */
// The getter returns null when the editor has NOT been user-edited since mount,
// so callers skip it — pulling/serializing an untouched doc would rewrite the
// file with Milkdown's reformatting (e.g. GFM table column padding) even though
// the user only viewed/switched modes. It yields serialized content only once a
// real edit has occurred.
const markdownGetters = new Map<string, () => string | null>();

export function registerMarkdownGetter(noteId: string, fn: () => string | null): void {
  markdownGetters.set(noteId, fn);
}

export function unregisterMarkdownGetter(noteId: string, fn: () => string | null): void {
  // Only delete if this exact getter is still registered — a remount's cleanup
  // must not clobber a newer registration for the same noteId.
  if (markdownGetters.get(noteId) === fn) markdownGetters.delete(noteId);
}

export function getMarkdownForNote(noteId: string): string | null {
  try {
    return markdownGetters.get(noteId)?.() ?? null;
  } catch {
    return null;
  }
}

const noteEditorViews = new Map<string, Set<EditorView>>();

export function registerEditorViewForNote(noteId: string, view: EditorView): void {
  let set = noteEditorViews.get(noteId);
  if (!set) {
    set = new Set();
    noteEditorViews.set(noteId, set);
  }
  set.add(view);
}

export function unregisterEditorViewForNote(noteId: string, view: EditorView): void {
  const set = noteEditorViews.get(noteId);
  if (!set) return;
  set.delete(view);
  if (set.size === 0) noteEditorViews.delete(noteId);
}

export function getEditorViewForNote(noteId: string): EditorView | null {
  const set = noteEditorViews.get(noteId);
  if (!set || set.size === 0) return null;
  if (activeEditorView && set.has(activeEditorView)) return activeEditorView;
  for (const v of set) return v;
  return null;
}
