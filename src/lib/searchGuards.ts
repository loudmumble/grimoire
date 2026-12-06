/**
 * Defensive guards for vault-search IPC results (V5: a malformed/non-array IPC
 * response must never crash the search). Pure + unit-tested so the guard can't
 * silently regress.
 */

export interface RawSearchMatch {
  path: string;
  line_number: number;
  line_text: string;
  match_start: number;
  match_end: number;
}

/** Coerce any IPC payload to an array — non-arrays become []. */
export function coerceMatchArray<T = RawSearchMatch>(raw: unknown): T[] {
  return Array.isArray(raw) ? (raw as T[]) : [];
}

/** A usable match is an object with a string `path` (used as the note key). */
export function isValidSearchMatch(rm: unknown): rm is RawSearchMatch {
  return !!rm && typeof rm === "object" && typeof (rm as { path?: unknown }).path === "string";
}
