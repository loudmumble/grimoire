/**
 * Telling our own saves apart from external changes in file-watcher events.
 *
 * The watcher used to ignore EVERY event for 3 seconds after any save. A file
 * that Grip sync, git or another editor created or changed in that window
 * (for example a new note arriving right after you pressed Ctrl+S) was
 * dropped for good and never appeared in the vault. Now only events for the
 * paths we just wrote are treated as echoes; everything else goes through.
 */
export interface WatchDelta {
  event: string;
  path: string;
}

export const SELF_WRITE_ECHO_MS = 3000;

/**
 * Returns the deltas that are NOT echoes of our own recent writes.
 * `recentWrites` maps a vault-relative path to the time we wrote it.
 * Returns null when the batch has no detail and falls inside the echo
 * window of some write: the caller can't tell, so it keeps the old skip.
 */
export function dropSelfWriteEchoes(
  deltas: WatchDelta[] | null | undefined,
  recentWrites: Map<string, number>,
  now: number,
  windowMs = SELF_WRITE_ECHO_MS,
): WatchDelta[] | null {
  for (const [p, t] of recentWrites) if (now - t >= windowMs) recentWrites.delete(p);
  if (!deltas || deltas.length === 0) return recentWrites.size > 0 ? null : [];
  return deltas.filter((d) => !recentWrites.has(d.path.replace(/\\/g, "/")));
}
