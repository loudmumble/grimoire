/**
 * Shared per-(vault, path) write serialization queue, baseline tracking, and
 * conflict-aware HTML persistence used by HtmlViewer, App.tsx's window-close
 * save handler, vault-switch settlement, and conflict resolution.
 */

import { invoke } from "@/lib/bridge";

const queues = new Map<string, Promise<unknown>>();
const baselines = new Map<string, string>();
const writeEpochs = new Map<string, number>();
const viewerCancelHooks = new Map<string, Set<() => void>>();

function keyFor(vault: string, filePath: string): string {
  return `${vault}\0${filePath}`;
}

function buildHtmlConflictPath(notePath: string): string {
  const dot = notePath.lastIndexOf(".");
  const stem = dot > 0 ? notePath.slice(0, dot) : notePath;
  const ext = dot > 0 ? notePath.slice(dot) : ".html";
  return `${stem}.conflict-${Date.now()}${ext}`;
}

export function setHtmlBaseline(vault: string, filePath: string, content: string): void {
  baselines.set(keyFor(vault, filePath), content);
}

export function getHtmlBaseline(vault: string, filePath: string): string | undefined {
  return baselines.get(keyFor(vault, filePath));
}

export function getHtmlWriteEpoch(vault: string, filePath: string): number {
  return writeEpochs.get(keyFor(vault, filePath)) ?? 0;
}

export function bumpHtmlWriteEpoch(vault: string, filePath: string): number {
  const key = keyFor(vault, filePath);
  const next = (writeEpochs.get(key) ?? 0) + 1;
  writeEpochs.set(key, next);
  return next;
}

export function registerHtmlViewerCancel(
  vault: string,
  filePath: string,
  cancelFn: () => void,
): () => void {
  const key = keyFor(vault, filePath);
  let set = viewerCancelHooks.get(key);
  if (!set) {
    set = new Set();
    viewerCancelHooks.set(key, set);
  }
  set.add(cancelFn);
  return () => {
    const cur = viewerCancelHooks.get(key);
    if (!cur) return;
    cur.delete(cancelFn);
    if (cur.size === 0) viewerCancelHooks.delete(key);
  };
}

export function cancelHtmlViewerTimers(vault: string, filePath: string): void {
  const hooks = viewerCancelHooks.get(keyFor(vault, filePath));
  if (!hooks) return;
  for (const fn of hooks) {
    try {
      fn();
    } catch { /* ignore */ }
  }
}

export function enqueueHtmlWrite<T>(
  vault: string,
  filePath: string,
  task: () => Promise<T>,
): Promise<T> {
  const key = keyFor(vault, filePath);
  const prev = queues.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  const cleanup = tail.finally(() => {
    if (queues.get(key) === cleanup) {
      queues.delete(key);
    }
  });
  queues.set(key, cleanup);
  return run;
}

export async function awaitPendingHtmlWrites(vault: string, filePath: string): Promise<void> {
  const pending = queues.get(keyFor(vault, filePath));
  if (pending) {
    await pending;
  }
}

/**
 * Conflict-aware HTML write:
 * - If `expectedEpoch` is provided and no longer matches, skips the stale write.
 * - If a known disk baseline exists and disk has diverged from both baseline and
 *   outgoing text, preserves the competing disk version via `create_file_exclusive`.
 *   If preserving that backup fails, throws WITHOUT overwriting the target file.
 * - If reading disk fails (e.g. file doesn't exist yet), proceeds with writing.
 */
export async function writeHtmlWithConflictCheck(
  vault: string,
  filePath: string,
  text: string,
  opts?: { expectedEpoch?: number },
): Promise<{ skipped: boolean }> {
  if (opts?.expectedEpoch !== undefined && getHtmlWriteEpoch(vault, filePath) !== opts.expectedEpoch) {
    return { skipped: true };
  }

  const baseline = getHtmlBaseline(vault, filePath);
  if (baseline !== undefined) {
    let onDisk: string | null = null;
    try {
      onDisk = await invoke<string>("read_file", {
        vault,
        path: filePath,
        expectedExtensions: [".html", ".htm"],
      });
    } catch {
      // File may not exist yet or cannot be read — proceed with write
      onDisk = null;
    }

    if (onDisk !== null && onDisk !== baseline && onDisk !== text) {
      // External writer modified the file while local buffer was dirty;
      // preserve the competing version before overwriting. If backup fails,
      // propagate the error so we never silently destroy external edits.
      const conflictPath = buildHtmlConflictPath(filePath);
      await invoke("create_file_exclusive", {
        vault,
        path: conflictPath,
        content: onDisk,
      });
    }
  }

  await invoke("write_file", { vault, path: filePath, content: text });
  setHtmlBaseline(vault, filePath, text);
  return { skipped: false };
}
