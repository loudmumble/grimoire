export interface NoteViewportState {
  scrollTop: number;
  cursorPos?: number;
}

const MAX_VIEWPORT_ENTRIES = 200;
const MAX_RENAME_HISTORY = 50;
const noteViewports = new Map<string, NoteViewportState>();
const recentRenames = new Map<string, string>();

/**
 * Save a note's scroll position (and optional cursor offset) in an in-memory
 * bounded LRU map so navigating away (e.g., clicking an Excalidraw drawing or
 * wikilink) and pressing Back restores the exact spot in the note.
 */
export function saveNoteViewport(noteId: string, state: NoteViewportState): void {
  if (!noteId) return;
  const scrollTop = Number.isFinite(state.scrollTop) ? Math.max(0, state.scrollTop) : 0;
  const existing = noteViewports.get(noteId);
  const next: NoteViewportState = {
    scrollTop,
    cursorPos:
      state.cursorPos !== undefined && Number.isFinite(state.cursorPos)
        ? Math.max(0, Math.floor(state.cursorPos))
        : existing?.cursorPos,
  };
  // Refresh LRU order
  noteViewports.delete(noteId);
  noteViewports.set(noteId, next);
  if (noteViewports.size > MAX_VIEWPORT_ENTRIES) {
    const oldestKey = noteViewports.keys().next().value;
    if (oldestKey !== undefined) {
      noteViewports.delete(oldestKey);
    }
  }
}

export function getNoteViewport(noteId: string): NoteViewportState | undefined {
  if (!noteId) return undefined;
  return noteViewports.get(noteId);
}

export function remapNoteViewport(oldNoteId: string, newNoteId: string): void {
  if (!oldNoteId || !newNoteId || oldNoteId === newNoteId) return;
  recentRenames.delete(oldNoteId);
  recentRenames.set(oldNoteId, newNoteId);
  if (recentRenames.size > MAX_RENAME_HISTORY) {
    const oldest = recentRenames.keys().next().value;
    if (oldest !== undefined) recentRenames.delete(oldest);
  }
  const existing = noteViewports.get(oldNoteId);
  if (!existing) return;
  noteViewports.delete(oldNoteId);
  noteViewports.set(newNoteId, existing);
}

/** True when `oldNoteId` was recently renamed directly to `newNoteId`. */
export function isRenamedFrom(oldNoteId: string, newNoteId: string): boolean {
  if (!oldNoteId || !newNoteId || oldNoteId === newNoteId) return false;
  return recentRenames.get(oldNoteId) === newNoteId;
}

export function clearNoteViewports(): void {
  noteViewports.clear();
  recentRenames.clear();
}

export interface ScrollRestoreOptions {
  /** Target scrollTop to restore. */
  targetScrollTop: number;
  /** Optional readiness gate (e.g. wait for Milkdown EditorView). */
  isReady?: () => boolean;
  /** Optional callback fired once when ready (e.g. restore cursor selection). */
  onReady?: () => void;
  /** Maximum animation frames to retry while async content/embeds expand. */
  maxFrames?: number;
}

/**
 * Restores `el.scrollTop` across animation frames while async editor content
 * or inline embeds finish laying out. Cancels immediately if the user scrolls,
 * clicks, or presses a key.
 */
export function scheduleScrollRestore(
  el: HTMLElement,
  options: ScrollRestoreOptions,
): () => void {
  const { targetScrollTop, isReady, onReady, maxFrames = 30 } = options;
  let cancelled = false;
  let rafId: number | null = null;
  let frames = 0;
  let readyCallbackFired = false;
  let stableAtTargetFrames = 0;

  const cancel = () => {
    cancelled = true;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    el.removeEventListener("wheel", cancel);
    el.removeEventListener("pointerdown", cancel);
    el.removeEventListener("touchstart", cancel);
    el.removeEventListener("keydown", cancel);
  };

  el.addEventListener("wheel", cancel, { passive: true });
  el.addEventListener("pointerdown", cancel, { passive: true });
  el.addEventListener("touchstart", cancel, { passive: true });
  el.addEventListener("keydown", cancel, { passive: true });

  const attempt = () => {
    if (cancelled) return;

    const ready = isReady ? isReady() : true;
    if (!ready) {
      if (frames++ < maxFrames) {
        rafId = window.requestAnimationFrame(attempt);
      } else {
        cancel();
      }
      return;
    }

    if (!readyCallbackFired) {
      readyCallbackFired = true;
      onReady?.();
    }

    if (targetScrollTop > 0) {
      el.scrollTop = targetScrollTop;
      const reachedTarget = Math.abs(el.scrollTop - targetScrollTop) <= 2;
      if (reachedTarget) {
        stableAtTargetFrames++;
        // Hold for 2 consecutive frames so late-mounting embeds don't shift us off
        if (stableAtTargetFrames >= 2 || frames >= maxFrames) {
          cancel();
          return;
        }
      } else {
        stableAtTargetFrames = 0;
      }
      if (frames++ < maxFrames) {
        rafId = window.requestAnimationFrame(attempt);
      } else {
        cancel();
      }
    } else {
      cancel();
    }
  };

  rafId = window.requestAnimationFrame(attempt);
  return cancel;
}
