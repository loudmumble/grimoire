/**
 * Normalize Milkdown-serialized markdown before storing/saving.
 *
 * Milkdown (remark-stringify) defensively backslash-escapes characters that
 * COULD be markdown syntax, turning plain markdown into noise that no other
 * editor writes ("file\_name", "\[citation\]", "5 \* 3"). Grimoire's contract
 * is that a note renders identically in any markdown editor, so this strips
 * the serializer's added escapes, but ONLY where the text keeps its meaning
 * without them. Everything the user wrote must survive an edit elsewhere in
 * the note:
 *
 *   - frontmatter, code (any fence length, ``` or ~~~, inline spans) and math
 *     are never touched
 *   - HTML the user wrote (<u>, <sub>, <div>, <br> in a table cell) is kept.
 *     The only tag Milkdown adds itself is "<br />" for an empty paragraph
 *   - `* _ ~` stay escaped when unescaping would create emphasis or
 *     strikethrough ("\*literal stars\*")
 *   - line-leading `* # + -` stay escaped when they would start a list or
 *     heading; "#tag" is not a heading, so it is unescaped
 *
 * Also restores wikilink brackets, removes empty-paragraph "<br />" markers
 * (each becomes one blank line on disk, see blankLinePlugin), trims trailing
 * whitespace per line outside code, and collapses trailing newlines to exactly
 * one (the `trailing` plugin keeps an empty paragraph at doc end).
 *
 * Expects serializer output. Do not run it on text from Source or Vim mode.
 */

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** Fenced code (also inside lists and quotes), inline code spans, and math. */
const PROTECTED_RE =
  /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)*(`{3,}|~{3,})[^`\n]*\n(?:[\s\S]*?\n)?[ \t>]*\1[`~]*[ \t]*$|(?<![`\\])(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\2(?!`)|(?<![\\$])(\$+)(?!\$)(?:(?!\n[ \t]*\n)[\s\S])+?(?<![\\$])\3(?!\$)|^[ \t>]*\$\$[ \t]*\n[\s\S]*?\n[ \t>]*\$\$[ \t]*$/gm;

/** An open/close tag, comment, declaration or autolink as CommonMark reads it (sticky). */
const HTML_OR_AUTOLINK_RE =
  /<(?:[a-zA-Z][a-zA-Z0-9-]*(?:\s+[a-zA-Z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|\/[a-zA-Z][a-zA-Z0-9-]*\s*>|[!?]|[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*>|[\w.!#$%&'*+/=?^`{|}~-]+@[\w.-]+>|(?:pre|script|style|textarea)\b)/y;

/** Everything before the caret on a line that still counts as its start: quote, list and task markers.
 * No two neighbouring parts match the same character, or long lines take exponential time. */
const LINE_LEAD = String.raw`[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?(?:>[ \t>]*)?)*`;
const AT_LINE_START_RE = new RegExp(`(?:^|\\n)${LINE_LEAD}$`);
const LEADING_TAG_OR_SIGN_RE = new RegExp(String.raw`^(${LINE_LEAD})\\(#(?=[^\s#])|[+-](?=[^\s+-]))`, "gm");

const LEADING_DASHES_RE = new RegExp(String.raw`^(${LINE_LEAD})\\(?=-{2,}[ \t]*\w)`, "gm");

const SPACE_RE = /\s/;
const PUNCT_RE = /[\p{P}\p{S}]/u;

/**
 * Unescape `\*`, `\_` and `\~` in one paragraph, keeping the backslash on any
 * run that could pair up as emphasis or strikethrough once unescaped.
 */
function unescapeDelimiters(paragraph: string): string {
  const runs: { ch: string; start: number; end: number; open: boolean; close: boolean; escaped: boolean }[] = [];
  const runRe = /(?<!\\)(?:\\?([*_~]))(?:\\?\1)*/g;
  for (let m = runRe.exec(paragraph); m; m = runRe.exec(paragraph)) {
    const start = m.index;
    const end = start + m[0].length;
    const ch = m[1];
    const before = paragraph[start - 1] ?? " ";
    const after = paragraph[end] === "\\" ? paragraph[end + 1] ?? " " : paragraph[end] ?? " ";
    const wsBefore = SPACE_RE.test(before), wsAfter = SPACE_RE.test(after);
    const pBefore = PUNCT_RE.test(before), pAfter = PUNCT_RE.test(after);
    const left = !wsAfter && (!pAfter || wsBefore || pBefore);
    const right = !wsBefore && (!pBefore || wsAfter || pAfter);
    runs.push({
      ch, start, end,
      open: ch === "_" ? left && (!right || pBefore) : left,
      close: ch === "_" ? right && (!left || pAfter) : right,
      escaped: m[0].includes("\\"),
    });
  }
  let out = "";
  let last = 0;
  runs.forEach((run, i) => {
    if (!run.escaped) return;
    const pairs =
      (run.open && runs.some((r, j) => j > i && r.ch === run.ch && r.close)) ||
      (run.close && runs.some((r, j) => j < i && r.ch === run.ch && r.open));
    if (pairs) return;
    // A line-leading "* " would become a list item.
    const lineStart = AT_LINE_START_RE.test(paragraph.slice(Math.max(0, run.start - 80), run.start));
    if (lineStart && run.ch !== "~" && (paragraph[run.end] ?? "\n").trim() === "") return;
    out += paragraph.slice(last, run.start) + paragraph.slice(run.start, run.end).replace(/\\/g, "");
    last = run.end;
  });
  return out + paragraph.slice(last);
}

export function cleanContent(content: string): string {
  const fm = content.match(FRONTMATTER_RE)?.[0] ?? "";
  let cleaned = fm ? content.slice(fm.length) : content;

  const spans: string[] = [];
  if (/[`$]|~~~/.test(cleaned)) {
    cleaned = cleaned.replace(PROTECTED_RE, (m) => {
      spans.push(m);
      return `\x00CC${spans.length - 1}\x00`;
    });
  }

  if (cleaned.includes("<br />")) {
    // A line holding ONLY "<br />" is Milkdown's serialization of an empty
    // paragraph (preserve-empty-line mode). Remove the line together with its
    // newline so one empty paragraph ⇔ one extra blank line on disk.
    cleaned = cleaned.replace(/^<br \/>(?:\n|$)/gm, "");
    // The same marker inside an otherwise empty list item or quote line...
    cleaned = cleaned.replace(/^([ \t]*(?:(?:>|[-*+]|\d+[.)]|\[[ xX]\])[ \t]*)+)<br \/>$/gm, "$1");
    // ...or as the whole content of a table cell.
    cleaned = cleaned.replace(/^[ \t>]*\|.*$/gm, (row) => row.replace(/(?<=\|)[ \t]*<br \/>[ \t]*(?=\|)/g, "  "));
  }

  if (cleaned.includes("<http")) {
    // The serializer wraps every bare URL in <…>. Put the bare form back where
    // it is still recognised as the same link.
    cleaned = cleaned.replace(
      /(^|[\s(])<(https?:\/\/[^\s<>()*~\\]*[\p{L}\p{N}/])>(?=$|\s|[.,;:!?)](?:\s|$))/gmu,
      "$1$2",
    );
  }

  if (cleaned.includes("|")) {
    // Table delimiter rows come out as "| - | :-: |"; write the usual form.
    cleaned = cleaned.replace(/^[ \t>]*\|(?:[ \t]*:?-+:?[ \t]*\|)+$/gm, (row) => row.replace(/-+/g, (d) => d.padEnd(3, "-")));
  }

  if (cleaned.includes("&#x20;")) {
    // An encoded space at the edge of a line carries no meaning.
    cleaned = cleaned.replace(/^([ \t>]*)(?:&#x20;[ \t]*)+/gm, "$1");
    cleaned = cleaned.replace(/(?:[ \t]*&#x20;)+[ \t]*$/gm, "");
  }

  if (cleaned.includes("\\")) {
    cleaned = cleaned.replace(/!\\\[\\\[/g, "![[");
    cleaned = cleaned.replace(/\\\]\\\]/g, "]]");
    cleaned = cleaned.replace(/(?<!!)\\\[\\\[/g, "[[");
    // Brackets always lose their escapes: a link, footnote or definition typed
    // by hand arrives here as escaped text and is meant as Markdown. Only a "!"
    // in front of a link stays escaped, or the link would turn into an image.
    cleaned = cleaned.replace(/(?<!\\)\\(?:!(?!\[(?!\[))|([$[\]()=:@]))/g, (_m, ch?: string) => ch ?? "!");
    // "www\\." is only escaped so it doesn't read as a bare web address.
    cleaned = cleaned.replace(/(?<=\bwww)\\\.(?=[-.\w])/gi, ".");
    if (/\\[*_~]/.test(cleaned)) {
      cleaned = cleaned.replace(/(?:[^\n]*\S[^\n]*(?:\n|$))+/g, (p) => (/\\[*_~]/.test(p) ? unescapeDelimiters(p) : p));
    }
    // Mid-line these are plain text; at line start they would form lists/headings.
    cleaned = cleaned.replace(/(?<=[^\n\\])\\([#+-])/g, (m, ch: string, at: number, all: string) =>
      AT_LINE_START_RE.test(all.slice(Math.max(0, at - 40), at)) ? m : ch);
    // "#tag" and "+1" are not a heading or a list, even at line start.
    cleaned = cleaned.replace(LEADING_TAG_OR_SIGN_RE, "$1$2");
    // Nor is "--- text" a rule or a list.
    cleaned = cleaned.replace(LEADING_DASHES_RE, "$1");
    // "---" on its own after a blank line is a rule, which is what was typed.
    cleaned = cleaned.replace(/(^|\n\n)\\(-{3,}|\*{3,}|_{3,})(?=\n|$)/g, "$1$2");
    // "&" only needs escaping in front of something that reads as an entity.
    cleaned = cleaned.replace(/(?<!\\)\\&(?!#?\w+;)/g, "&");
    // "<" only needs escaping where it would open a tag or an autolink.
    cleaned = cleaned.replace(/(?<!\\)\\</g, (m, at: number, all: string) => {
      HTML_OR_AUTOLINK_RE.lastIndex = at + 1;
      return HTML_OR_AUTOLINK_RE.test(all) ? m : "<";
    });
  }

  if (cleaned.includes(" \n") || cleaned.endsWith(" ")) {
    cleaned = cleaned.replace(/ +$/gm, "");
  }
  if (cleaned.endsWith("\n\n")) {
    cleaned = cleaned.replace(/\n+$/, "\n");
  }

  if (spans.length > 0) {
    // eslint-disable-next-line no-control-regex -- \x00 sentinels for protected spans
    cleaned = cleaned.replace(/\x00CC(\d+)\x00/g, (_, i) => spans[Number(i)]);
  }
  return fm + cleaned;
}
