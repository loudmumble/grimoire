/**
 * Find the link under a cursor offset in one line of Markdown source. Used by
 * the Source and Vim mode menus so right-clicking a link offers the same link
 * items as Edit and Reading mode.
 */
export type SourceLink =
  | { kind: "wikilink"; target: string; raw: string }
  | { kind: "url"; url: string };

const WIKILINK_RE = /!?\[\[([^\]\n]+)\]\]/g;
const MD_LINK_RE = /\[[^\]\n]*\]\((https?:\/\/[^)\s]+)\)/g;
const BARE_URL_RE = /https?:\/\/[^\s<>()[\]]+/g;

function hit(re: RegExp, line: string, offset: number): RegExpExecArray | null {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    if (offset >= m.index && offset <= m.index + m[0].length) return m;
  }
  return null;
}

/** Wikilink target without alias, heading or block reference. */
export function wikilinkNoteTarget(inner: string): string {
  return inner.split("|")[0].split("#")[0].split("^")[0].trim();
}

export function linkAtOffset(line: string, offset: number): SourceLink | null {
  const w = hit(WIKILINK_RE, line, offset);
  if (w) {
    const target = wikilinkNoteTarget(w[1]);
    // raw keeps #heading / #^block (alias dropped) so Open link can jump there.
    return target ? { kind: "wikilink", target, raw: w[1].split("|")[0].trim() } : null;
  }
  const md = hit(MD_LINK_RE, line, offset);
  if (md) return { kind: "url", url: md[1] };
  const bare = hit(BARE_URL_RE, line, offset);
  if (bare) return { kind: "url", url: bare[0].replace(/[.,;:!?]+$/, "") };
  return null;
}
