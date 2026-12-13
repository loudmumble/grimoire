/**
 * Shared task-list checkbox toggling and daily-note task carry-forward helpers used by:
 *  - Reading mode & Split preview (MarkdownPreview.tsx)
 *  - Right Sidebar Tasks & Calendar panels (RightSidebar.tsx)
 *  - Structured ```tasks query blocks (StructuredQueryBlock.tsx)
 *  - Daily Note creation (App.tsx)
 */

import { useStore } from "@/store";
import { writeNote } from "@/lib/vault";
import { getLiveNoteContent } from "@/lib/liveContent";

const TASK_LINE_RE = /^((?:[ \t]*>[ \t]*)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\])/;
const INCOMPLETE_TASK_RE = /^(?:[ \t]*>[ \t]*)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[ \][ \t]+.+$/gm;

/** Toggle `- [ ]` <-> `- [x]` (including ordered and blockquoted tasks) on a specific 1-based line number. */
export function toggleTaskAtLine(
  markdown: string,
  lineNumber: number,
  expected?: { text?: string; done?: boolean },
): string | null {
  const lines = markdown.split("\n");
  const idx = lineNumber - 1;
  if (idx < 0 || idx >= lines.length) return null;
  const line = lines[idx];
  const m = line.match(TASK_LINE_RE);
  if (!m) return null;
  const isDone = m[2] !== " ";
  if (expected?.done !== undefined && isDone !== expected.done) return null;
  if (expected?.text !== undefined) {
    const actualText = line.slice(m[0].length).trim();
    if (actualText !== expected.text.trim()) return null;
  }
  const nextMark = isDone ? " " : "x";
  lines[idx] = line.replace(TASK_LINE_RE, `$1${nextMark}$3`);
  return lines.join("\n");
}

/** Toggle the Nth (0-based) task item in `markdown`, skipping fenced code blocks and YAML frontmatter. */
export function toggleTaskAtIndex(markdown: string, taskIndex: number): string | null {
  const lines = markdown.split("\n");
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let inFrontmatter = lines[0]?.trim() === "---";
  let seen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inFrontmatter) {
      if (i > 0 && line.trim() === "---") inFrontmatter = false;
      continue;
    }
    const fenceMatch = line.match(/^(?:[ \t]*>[ \t]*)*[ \t]{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    if (TASK_LINE_RE.test(line)) {
      if (seen === taskIndex) {
        return toggleTaskAtLine(markdown, i + 1);
      }
      seen++;
    }
  }
  return null;
}

const noteToggleQueues = new Map<string, Promise<unknown>>();

function enqueueNoteToggle<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = noteToggleQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const cleanup = next.finally(() => {
    if (noteToggleQueues.get(key) === cleanup) {
      noteToggleQueues.delete(key);
    }
  });
  noteToggleQueues.set(key, cleanup);
  return next;
}

/**
 * Toggle a task inside any vault note (open or unopened), persist to disk,
 * and synchronize the store + open editor views. Serialized per note so
 * rapid overlapping toggles never clobber each other or newer editor edits.
 */
export function toggleNoteTask(
  noteId: string,
  target: { line?: number; taskIndex?: number; expectedText?: string; expectedDone?: boolean },
): Promise<boolean> {
  const initialVault = useStore.getState().vaultPath ?? "";
  return enqueueNoteToggle(`${initialVault}::${noteId}`, async () => {
    const st = useStore.getState();
    const vp = st.vaultPath;
    if (!vp) return false;
    if (st.readOnlyNoteIds.includes(noteId)) return false;

    const note = st.notes.find((n) => n.id === noteId);
    if (!note) return false;

    let current: string;
    try {
      current = await getLiveNoteContent(vp, note);
    } catch {
      return false;
    }

    const storeBeforeWrite = useStore.getState().noteContent.get(noteId);

    const updated =
      target.line != null
        ? toggleTaskAtLine(current, target.line, {
            text: target.expectedText,
            done: target.expectedDone,
          })
        : target.taskIndex != null
          ? toggleTaskAtIndex(current, target.taskIndex)
          : null;

    if (updated === null || updated === current) return false;

    await writeNote(vp, note.path, updated);
    const after = useStore.getState();
    if (after.vaultPath !== vp) return true;

    // Only replace store content and clear unsaved state if the editor has not
    // advanced with newer user edits while the async write was in-flight.
    const storeAfterWrite = after.noteContent.get(noteId);
    const editorAdvanced =
      storeAfterWrite !== undefined &&
      storeBeforeWrite !== undefined &&
      storeAfterWrite !== storeBeforeWrite;

    if (!editorAdvanced) {
      after.forceSetNoteContent(noteId, updated);
      after.setNoteMetaFromContent(noteId, updated);
      after.markSaved(noteId);
      after.bumpExternalVersion(noteId);
    }
    return true;
  });
}

/**
 * Find the most recent prior daily note (within 14 days before `targetDateStr`)
 * and extract its incomplete tasks (including indented subtasks and `*`/`+` bullets),
 * reading live unsaved content if that daily note is currently open.
 */
export async function collectCarryForwardTasks(
  vaultPath: string,
  targetDateStr: string,
): Promise<string[]> {
  const parts = targetDateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return [];
  const baseDate = new Date(parts[0], parts[1] - 1, parts[2]);
  const st = useStore.getState();

  for (let offset = 1; offset <= 14; offset++) {
    const d = new Date(baseDate);
    d.setDate(d.getDate() - offset);
    const str = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const candidateId = `daily/${str}.md`;
    const prior = st.notes.find((n) => n.path === candidateId || n.id === candidateId);
    if (!prior) continue;
    try {
      const text = await getLiveNoteContent(vaultPath, prior);
      return text.match(INCOMPLETE_TASK_RE) ?? [];
    } catch {
      return [];
    }
  }
  return [];
}
