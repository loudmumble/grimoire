/**
 * Unlinked mentions — find plain-text occurrences of a note's title in OTHER
 * notes that are not yet wikilinks, and convert them into [[links]].
 *
 * Matching/linkifying must never touch text that is already a wikilink or
 * inside code (fenced or inline). Pure + unit-tested so the link-rewriting
 * contract can't silently regress.
 */

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Source fragments for the regions we must never rewrite into, matched FIRST in
// any alternation so a title can't be captured inside them.
const PROTECTED =
  "^---\\r?\\n[\\s\\S]*?\\r?\\n---(?:\\r?\\n|$)|```[\\s\\S]*?```|`[^`\\n]*`|\\[\\[[^\\]]+\\]\\]|\\[[^\\]\\n]*\\]\\([^)\\n]+\\)|https?:\\/\\/[^\\s<>()\\[\\]]+";

// Pre-compiled protected-region regex (avoids recompiling on every note).
const PROTECTED_RE = new RegExp(PROTECTED, "g");

// Blank out protected regions (kept same length) so title detection ignores
// them. Used for detection + snippet only.
function maskProtectedRegions(content: string): string {
  PROTECTED_RE.lastIndex = 0;
  return content.replace(PROTECTED_RE, (m) => " ".repeat(m.length));
}

/** Whole-word, case-insensitive title matcher (no leading/trailing word char). */
function mentionRegex(title: string): RegExp {
  return new RegExp(`(?<![\\w/#])(${escapeRe(title)})(?![\\w])`, "gi");
}

/** True if `content` mentions `title` as plain text outside links/code. */
export function hasUnlinkedMention(content: string, title: string): boolean {
  if (!title.trim()) return false;
  // Fast native pre-check: skips ~99.5% of notes in large vaults without
  // allocating a masked string or compiling/running a RegExp.
  if (!content.toLowerCase().includes(title.toLowerCase())) return false;
  return mentionRegex(title).test(maskProtectedRegions(content));
}

/** A short context snippet around the first unlinked mention (for display). */
export function unlinkedMentionSnippet(content: string, title: string): string {
  if (!title.trim() || !content.toLowerCase().includes(title.toLowerCase())) return "";
  const masked = maskProtectedRegions(content);
  const m = mentionRegex(title).exec(masked);
  if (!m) return "";
  const idx = m.index;
  const start = Math.max(0, idx - 40);
  return (
    (start > 0 ? "…" : "") +
    content.slice(start, idx + title.length + 40).replace(/\n+/g, " ").trim() +
    "…"
  );
}

/**
 * Convert every unlinked mention of `title` into a wikilink, leaving existing
 * links and code untouched. Preserves the visible text via an alias when the
 * mention's casing differs from the canonical title.
 *
 * Single pass: the alternation matches a PROTECTED region OR a title mention.
 * Protected regions come first, so the title alternative can never match inside
 * a wikilink or code span — they are returned verbatim.
 */
export function linkifyMentions(content: string, title: string): string {
  if (!title.trim()) return content;
  const combined = new RegExp(
    `(${PROTECTED})|(?<![\\w/#])(${escapeRe(title)})(?![\\w])`,
    "gi",
  );
  return content.replace(combined, (_full, protectedRegion, mention) => {
    if (protectedRegion !== undefined) return protectedRegion;
    return mention === title ? `[[${title}]]` : `[[${title}|${mention}]]`;
  });
}
