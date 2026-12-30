import fs from "fs";
import path from "path";

const fileWriteQueues = new Map<string, Promise<unknown>>();

function canonicalLockKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  const trailing: string[] = [];
  let current = resolved;
  while (true) {
    try {
      const real = fs.realpathSync(current);
      return trailing.length > 0 ? path.join(real, ...trailing.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      trailing.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Serialize read-modify-write sequences per canonical physical file path across
 * IPC handlers (e.g., editor `write_file` and inbound daily-note appends) so
 * competing writes never interleave or clobber each other.
 */
export function enqueueFileWrite<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const key = canonicalLockKey(filePath);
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
