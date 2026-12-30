import path from "path";

const fileWriteQueues = new Map<string, Promise<unknown>>();

/**
 * Serialize read-modify-write sequences per canonical file path across IPC
 * handlers (e.g., editor `write_file` and inbound daily-note appends) so
 * competing writes never interleave or clobber each other.
 */
export function enqueueFileWrite<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(filePath);
  const prev = fileWriteQueues.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.then(() => undefined, () => undefined).finally(() => {
    if (fileWriteQueues.get(key) === cleanup) {
      fileWriteQueues.delete(key);
    }
  });
  fileWriteQueues.set(key, cleanup);
  return next;
}
