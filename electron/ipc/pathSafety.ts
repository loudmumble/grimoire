/**
 * True only when a path has a real ".." SEGMENT. A plain substring check also
 * rejected legitimate names such as "Wait... what.md" or "v1..v2.md", making
 * those notes impossible to open or save (P0-5).
 */
export function hasParentSegment(p: string): boolean {
  return p.split(/[\\/]/).some((seg) => seg === "..");
}
