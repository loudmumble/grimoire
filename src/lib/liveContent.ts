/**
 * Live note content — the single safe way to get a note's CURRENT text.
 *
 * `notes[].content` is only populated for notes created in this session; for
 * every note loaded from disk it stays "" because content is lazy-loaded into
 * the store's `noteContent` map. Code that read `note.content` therefore saw an
 * empty note and, when it wrote back (Kanban status change, Make a copy),
 * erased the file. Anything that reads a note's text in order to WRITE a
 * derived version must go through `getLiveNoteContent`.
 */
import { useEffect, useState } from "react";
import { useStore, type Note } from "@/store";
import { getMarkdownForNote } from "@/components/editor/editorViewRef";
import { cleanContent } from "@/lib/cleanContent";
import { readNote, writeNote } from "@/lib/vault";
import { invoke } from "@/lib/bridge";
import { isUntitledNotePath, replaceUntitledHeading } from "@/lib/noteTitleSync";
import type { NoteMeta } from "@/lib/noteMeta";

/**
 * Pull a note's live, un-debounced Milkdown content (if a WYSIWYG editor for it
 * is currently mounted) into the store. Milkdown's markdownUpdated listener is
 * debounced 200ms, so any teardown that happens within that window — mode/note
 * switch, window close, external-sync refresh — would otherwise see (and persist)
 * stale content, silently dropping the most recent edits. Safe no-op when no
 * editor for the note is mounted (e.g. source/reading mode, where edits already
 * reach the store synchronously).
 */
export function commitLiveEditorContent(noteId: string | null | undefined): void {
  if (!noteId) return;
  const live = getMarkdownForNote(noteId);
  if (live === null) return;
  const cleaned = cleanContent(live);
  const store = useStore.getState();
  // Mark dirty on a genuine change so the window-close save loop (which iterates
  // unsavedNoteIds) persists this note even when its 200ms-debounced
  // markdownUpdated never fired to mark it unsaved itself.
  if (store.getNoteContent(noteId) !== cleaned) {
    store.markUnsaved(noteId);
  }
  store.setNoteContent(noteId, cleaned);
}

/**
 * Return the note's current text: the in-memory copy when the note has been
 * loaded this session (including unsaved edits and any live WYSIWYG doc),
 * otherwise the file on disk. Throws if the note is not loaded and the disk
 * read fails — callers must NOT fall back to "" and write, or they destroy
 * the note.
 */
export async function getLiveNoteContent(vaultPath: string, note: Note): Promise<string> {
  commitLiveEditorContent(note.id);
  const store = useStore.getState();
  store.flushPendingContent();
  const s = useStore.getState();
  if (s.loadedNoteIds.has(note.id)) {
    const inMemory = s.noteContent.get(note.id);
    if (inMemory !== undefined) return inMemory;
  }
  return readNote(vaultPath, note.path || note.id);
}

/**
 * Store an externally-derived new version of a note (e.g. a Kanban status
 * change) so an open editor shows it and auto-save can't write the stale
 * editor doc back over it.
 */
export function applyNoteContentChange(noteId: string, content: string): void {
  const s = useStore.getState();
  const words = content.trim().split(/\s+/).filter(Boolean).length;
  s.updateNote(noteId, { content, wordCount: words });
  s.forceSetNoteContent(noteId, content);
  s.bumpExternalVersion(noteId);
}

/**
 * Rename a note on disk, update the store as soon as the file has moved, then
 * rewrite wikilinks to it across the vault from each note's LIVE text.
 * Throws (and changes nothing) if the file rename itself fails. Returns paths
 * whose links could not be rewritten, and `linkScanError` if the vault could
 * not be searched for links at all, so the caller can warn the user.
 */
export async function renameNoteAndLinks(
  vaultPath: string,
  note: Note,
  newPath: string,
  newTitle: string,
  opts?: { syncUntitledHeading?: boolean },
): Promise<{ failed: string[]; linkScanError?: string }> {
  const { renameNoteWithLinkUpdate } = await import("@/lib/vault");
  const shouldSyncHeading = Boolean(opts?.syncUntitledHeading && isUntitledNotePath(note.path) && !isUntitledNotePath(newPath));
  if (shouldSyncHeading) {
    commitLiveEditorContent(note.id);
    useStore.getState().flushPendingContent();
  }
  const s = useStore.getState();
  const result = await renameNoteWithLinkUpdate(
    vaultPath, note.path, newPath, note.title, newTitle,
    s.notes, s.autoUpdateLinks,
    applyNoteContentChange,
    (n) => getLiveNoteContent(vaultPath, n),
    () => useStore.getState().renameNote(note.id, newPath, newTitle, newPath),
  );
  if (shouldSyncHeading && useStore.getState().vaultPath === vaultPath) {
    try {
      const after = useStore.getState();
      const wasUnsaved = after.unsavedNoteIds.has(newPath);
      const currentContent = after.loadedNoteIds.has(newPath) && after.noteContent.has(newPath)
        ? after.noteContent.get(newPath)!
        : await readNote(vaultPath, newPath);
      const synced = replaceUntitledHeading(currentContent, newTitle);
      if (synced !== null) {
        await writeNote(vaultPath, newPath, synced);
        if (useStore.getState().vaultPath === vaultPath) {
          applyNoteContentChange(newPath, synced);
          useStore.getState().setNoteMetaFromContent(newPath, synced);
          if (!wasUnsaved) useStore.getState().markSaved(newPath);
        }
      }
    } catch (err) {
      console.warn(`Could not sync # Untitled heading in "${newPath}":`, err);
    }
  }
  return result;
}

/** The warning to show after a rename/move whose link repair was incomplete, or null. */
export function linkRepairWarning(verb: "Renamed" | "Moved", r: { failed: string[]; linkScanError?: string }): string | null {
  if (r.linkScanError) {
    return `${verb}, but links to it could not be updated because the vault couldn't be searched (${r.linkScanError}). Notes that link to the old name still point to it.`;
  }
  if (r.failed.length > 0) {
    return `${verb}, but links in ${r.failed.length} note(s) could not be updated:\n${r.failed.join("\n")}`;
  }
  return null;
}

/**
 * React hook: the note's current in-memory text (re-renders as it changes),
 * or "" until it is loaded. Use for panels about the ACTIVE note (Outgoing
 * Links, AI Link Suggest, word count) instead of `note.content` (P1-1).
 */
export function useLiveNoteContent(noteId: string | null | undefined): string {
  return useStore((s) => (noteId ? s.noteContent.get(noteId) ?? "" : ""));
}

/** React hook: vault-wide metadata map (tags, tasks, links, frontmatter). */
export function useNoteMeta(): Map<string, NoteMeta> {
  return useStore((s) => s.noteMeta);
}

/**
 * Like useLiveNoteContent, but only settles after `ms` of no typing, so
 * panels that scan the whole vault against the active note don't re-run on
 * every 50ms keystroke flush. Switching notes updates immediately.
 */
export function useSettledNoteContent(noteId: string | null | undefined, ms = 400): string {
  const live = useLiveNoteContent(noteId);
  const [settled, setSettled] = useState<{ id: string | null | undefined; text: string }>({ id: noteId, text: live });
  useEffect(() => {
    const t = setTimeout(() => setSettled({ id: noteId, text: live }), ms);
    return () => clearTimeout(t);
  }, [noteId, live, ms]);
  return settled.id === noteId ? settled.text : live;
}

/**
 * Re-scan every note's metadata from disk and merge it into the store. Notes
 * loaded/edited this session keep their live-derived meta.
 */
export async function refreshVaultMeta(vault: string): Promise<void> {
  const results = await invoke<[string, NoteMeta][]>("scan_vault_meta", { vault });
  if (useStore.getState().vaultPath !== vault || !results?.length) return;
  const st = useStore.getState();
  const merged = new Map(results);
  for (const [id, meta] of st.noteMeta) if (st.loadedNoteIds.has(id)) merged.set(id, meta);
  st.setNoteMetaAll([...merged]);
  useStore.setState((s) => ({
    notes: s.notes.map((n) => {
      const meta = merged.get(n.id);
      return meta ? { ...n, tags: meta.tags, wordCount: meta.wordCount } : n;
    }),
  }));
}

/**
 * Folder copy/move, consolidation and other bulk operations reload the note
 * list with setNotes(), which knows nothing about metadata — the new notes
 * would show no tags or tasks until the next vault load. Watch for Markdown
 * notes without meta and re-scan once things settle. Returns an unsubscribe.
 */
export function installMetaBackfill(delayMs = 600): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastNotes = useStore.getState().notes;
  let lastVault = useStore.getState().vaultPath;
  const tried = new Set<string>();
  const unsub = useStore.subscribe((s) => {
    if (s.notes === lastNotes) return;
    lastNotes = s.notes;
    // noteMeta is empty until the vault-load scan lands; that scan covers it.
    if (!s.vaultPath || s.vaultLoading || s.noteMeta.size === 0) return;
    if (s.vaultPath !== lastVault) { lastVault = s.vaultPath; tried.clear(); }
    // Each id is only tried once, so a file the scan can't read (or skips)
    // can't trigger a rescan → setState → rescan loop.
    const missing = s.notes.filter((n) => n.path.toLowerCase().endsWith(".md") && !s.noteMeta.has(n.id) && !tried.has(n.id));
    if (missing.length === 0) return;
    for (const n of missing) tried.add(n.id);
    if (timer) clearTimeout(timer);
    const vault = s.vaultPath;
    timer = setTimeout(() => {
      timer = null;
      refreshVaultMeta(vault).catch((err) => console.warn("meta backfill failed:", err));
    }, delayMs);
  });
  return () => { if (timer) clearTimeout(timer); unsub(); };
}
