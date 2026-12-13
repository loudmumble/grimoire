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
 * Only gaps between top-level blocks count: a gap next to a list item or an
 * indented line is left alone, because inserting HTML there would split the
 * list (the editor treats a list as one block and adds nothing inside it).
 * Call this after fenced code has been swapped for placeholders.
 */
export const READING_BLANK_LINE_HTML = '<p class="grimoire-blank-line"><br></p>';

const LIST_OR_INDENT_RE = /^(?:[ \t]+\S|[-*+][ \t]|\d+[.)][ \t])/;

export function materializeReadingBlankLines(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() !== "") { out.push(line); i++; continue; }
    // Measure the blank run.
    let j = i;
    while (j < lines.length && lines[j].trim() === "") j++;
    const run = j - i;
    const prev = out.length ? out[out.length - 1] : null;
    const next = j < lines.length ? lines[j] : null;
    const between = prev !== null && next !== null;
    const extra = run - 1;
    if (between && extra > 0 && !LIST_OR_INDENT_RE.test(prev) && !LIST_OR_INDENT_RE.test(next)) {
      out.push("");
      for (let k = 0; k < extra; k++) { out.push(READING_BLANK_LINE_HTML, ""); }
    } else {
      for (let k = 0; k < run; k++) out.push(lines[i + k]);
    }
    i = j;
  }
  return out.join("\n");
}
