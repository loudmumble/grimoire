/**
 * Normalize Milkdown-serialized markdown before storing/saving.
 *
 * Milkdown (remark-stringify) defensively backslash-escapes characters that
 * COULD be markdown syntax — `[`, `]`, `(`, `)`, `#`, `*`, `_`, `!`, `~` —
 * turning universal markdown into noise that no other editor writes
 * ("file\_name", "\[citation\]", "5 \* 3"). Grimoire's contract is that a
 * note renders identically in any markdown editor, so this strips the
 * serializer's added escapes:
 *
 *   - code fences and inline code spans are protected first (escapes inside
 *     code are literal content)
 *   - `[ ] ( ) ! ~ =` are unescaped everywhere
 *   - `* _ # - +` are unescaped only when NOT at the start of a line —
 *     a line-leading "\* " or "\# " unescaped would re-parse as a list
 *     item / heading and change the document's meaning
 *   - a preceding backslash blocks unescaping (`\\*` stays a literal
 *     backslash + asterisk)
 *
 * Also restores wikilink brackets, removes solo-<br /> lines (Milkdown's
 * empty-paragraph serialization — each becomes one blank line on disk, see
 * blankLinePlugin), converts remaining inline <br> to newlines, strips stray
 * HTML tags (except <mark>), trims trailing whitespace per line, and
 * collapses trailing newlines to exactly one (the `trailing` plugin keeps an
 * empty paragraph at doc end which otherwise appended a blank line on save).
 *
 * Shared by App.tsx (editor save pipeline) and plugins that serialize the
 * active editor document directly (e.g. Excalidraw wikilink insertion).
 */
export function cleanContent(content: string): string {
  const hasCode = content.includes("`");
  const hasAngle = content.includes("<");
  const hasBackslash = content.includes("\\");

  // Protect fenced code blocks and inline code spans FIRST so code content
  // (generics, #include <iostream>, JSX, <br>, literal backslashes, [[...]])
  // is never mutated by Milkdown normalization rules.
  const codeSpans: string[] = [];
  let cleaned = content;
  if (hasCode && (hasAngle || hasBackslash)) {
    cleaned = cleaned.replace(/```[\s\S]*?```|`[^`\n]*`/g, (m) => {
      codeSpans.push(m);
      return `\x00CC${codeSpans.length - 1}\x00`;
    });
  }

  if (hasAngle) {
    // A line holding ONLY "<br />" is Milkdown's serialization of an empty
    // paragraph (preserve-empty-line mode). Remove the line together with its
    // newline so one empty paragraph ⇔ one extra blank line on disk.
    cleaned = cleaned.replace(/^<br\s*\/?>\n/gm, "");
    cleaned = cleaned.replace(/^<br\s*\/?>$/gm, "");
    cleaned = cleaned.replace(/<br\s*\/?>/gi, "\n");
    // Strip stray Milkdown-emitted HTML wrapper tags (except <mark>), but only
    // match real HTML tag names (not prose comparisons like `a < b && c > d`).
    cleaned = cleaned.replace(
      /<\/?(?!mark\b)(?:span|div|p|font|u|b|i|em|strong|sub|sup|small|big|center|section|article|header|footer|aside|nav|main|figure|figcaption)\b[^>]*>/gi,
      "",
    );
  }

  if (hasBackslash) {
    cleaned = cleaned.replace(/!\\\[\\\[/g, "![[");
    cleaned = cleaned.replace(/\\\]\\\]/g, "]]");
    cleaned = cleaned.replace(/(?<!!)\\\[\\\[/g, "[[");
    // Safe anywhere: these never change block structure.
    cleaned = cleaned.replace(/(?<!\\)\\([$[\]()!~=])/g, "$1");
    // Safe only mid-line: at line start they would form lists/headings.
    cleaned = cleaned.replace(/(?<=[^\n\\])\\([*_#+-])/g, "$1");
  }

  if (codeSpans.length > 0) {
    // eslint-disable-next-line no-control-regex -- \x00 sentinels for protected code spans
    cleaned = cleaned.replace(/\x00CC(\d+)\x00/g, (_, i) => codeSpans[Number(i)]);
  }

  if (cleaned.includes(" \n") || cleaned.endsWith(" ")) {
    cleaned = cleaned.replace(/ +$/gm, "");
  }
  if (cleaned.endsWith("\n\n")) {
    cleaned = cleaned.replace(/\n+$/, "\n");
  }
  return cleaned;
}
