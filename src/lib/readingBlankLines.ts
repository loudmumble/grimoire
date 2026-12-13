/**
 * Reading-mode counterpart of the editor's blank-line preservation
 * (components/editor/blankLinePlugin.ts).
 *
 * Edit mode shows each EXTRA blank line between two top-level blocks as an
 * empty paragraph, so a note keeps its real spacing (Obsidian parity).
 * CommonMark rendering drops those runs, so the same note looked tighter in
 * Reading mode. This inserts one empty paragraph per extra blank line, using
 * the same rule as the editor, so both modes line up.
 *
 * Only gaps between top-level blocks count. A gap INSIDE a list (list or
 * indented lines on both sides) is left alone, because inserting HTML there
 * would split the list; the editor treats a list as one block and adds
 * nothing inside it. Gaps before or after a list are block boundaries and do
 * get the empty paragraphs, as in the editor.
 *
 * Raw HTML blocks that may contain blank lines (<pre>, <script>, <style>,
 * <textarea>, <!-- -->) are copied through untouched: markup inserted there
 * would reach the rendered block. Call this after fenced code has been
 * swapped for placeholders.
 */
export const READING_BLANK_LINE_HTML = '<p class="grimoire-blank-line"><br></p>';

const LIST_OR_INDENT_RE = /^(?:[ \t]+\S|[-*+][ \t]|\d+[.)][ \t])/;

/** CommonMark HTML blocks that only end at their closing tag (types 1 and 2). */
const RAW_HTML_OPEN_RE = /^ {0,3}<(pre|script|style|textarea)(?:\s|>|$)/i;
const HTML_COMMENT_OPEN_RE = /^ {0,3}<!--/;

export function materializeReadingBlankLines(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Copy raw HTML blocks verbatim up to and including their end line.
    const tag = line.match(RAW_HTML_OPEN_RE)?.[1];
    const endRe = tag ? new RegExp(`</${tag}>`, "i") : HTML_COMMENT_OPEN_RE.test(line) ? /-->/ : null;
    if (endRe) {
      let j = i;
      // After stripping the opener, "<!-->" and "<!--->" are complete comments
      // (CommonMark), so a leading ">" / "->" ends the block on this line.
      const firstRest = tag ? line : line.replace(/^ {0,3}<!--/, "").replace(/^-?>/, "-->");
      while (j < lines.length && !endRe.test(j === i ? firstRest : lines[j])) j++;
      const end = Math.min(j, lines.length - 1);
      for (let k = i; k <= end; k++) out.push(lines[k]);
      i = end + 1;
      continue;
    }
    if (line.trim() !== "") { out.push(line); i++; continue; }
    // Measure the blank run.
    let j = i;
    while (j < lines.length && lines[j].trim() === "") j++;
    const run = j - i;
    const prev = out.length ? out[out.length - 1] : null;
    const next = j < lines.length ? lines[j] : null;
    const between = prev !== null && next !== null;
    const extra = run - 1;
    const insideList = between && LIST_OR_INDENT_RE.test(prev) && LIST_OR_INDENT_RE.test(next);
    if (between && extra > 0 && !insideList) {
      out.push("");
      for (let k = 0; k < extra; k++) { out.push(READING_BLANK_LINE_HTML, ""); }
    } else {
      for (let k = 0; k < run; k++) out.push(lines[i + k]);
    }
    i = j;
  }
  return out.join("\n");
}
