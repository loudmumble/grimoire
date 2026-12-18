/**
 * Build a sync conflict-copy path next to a note:
 * "<stem>.conflict-<device>-<YYYYMMDDTHHMMSS>.<ext>".
 *
 * Used wherever a version would otherwise be clobbered (external edits,
 * cloud sync) — keep-both policy, never lose data. ConflictCleanup parses
 * this shape back to find the original note.
 */
export function buildConflictPath(notePath: string, deviceId: string, d: Date = new Date()): string {
  const p = (x: number) => String(x).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const slash = notePath.lastIndexOf("/");
  const dot = notePath.lastIndexOf(".");
  const suffix = `.conflict-${deviceId}-${stamp}`;
  if (dot > slash + 1 && dot > 0) {
    return `${notePath.slice(0, dot)}${suffix}${notePath.slice(dot)}`;
  }
  return `${notePath}${suffix}`;
}
