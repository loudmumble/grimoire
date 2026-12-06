/**
 * Advanced search query parser.
 * Supports operators: file:"query", content:"query", tag:"name", path:prefix
 */

export interface ParsedQuery {
  raw: string;
  textQuery: string;
  fileFilter?: string;
  contentFilter?: string;
  tagFilter?: string;
  pathFilter?: string;
}

const OPERATOR_RE = /(?:file|content|tag|path):"[^"]*"|(?:file|content|tag|path):[^\s]*/gi;

export function parseSearchQuery(raw: string): ParsedQuery {
  const result: ParsedQuery = { raw, textQuery: "" };
  let remaining = raw;

  // Extract operators
  const matches = raw.match(OPERATOR_RE);
  if (matches) {
    for (const match of matches) {
      remaining = remaining.replace(match, "");
      const colonIdx = match.indexOf(":");
      const key = match.slice(0, colonIdx).toLowerCase();
      let value = match.slice(colonIdx + 1);
      // Strip surrounding quotes
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1);
      }
      switch (key) {
        case "file": result.fileFilter = value; break;
        case "content": result.contentFilter = value; break;
        case "tag": result.tagFilter = value; break;
        case "path": result.pathFilter = value; break;
      }
    }
  }

  result.textQuery = remaining.trim();
  return result;
}

/**
 * Check if a note matches the parsed query.
 */
export function matchesQuery(
  note: { title: string; path: string; content: string; tags: string[] },
  parsed: ParsedQuery,
  caseSensitive = false,
): boolean {
  const ci = (s: string) => caseSensitive ? s : s.toLowerCase();

  // Tag filter
  if (parsed.tagFilter) {
    const tag = ci(parsed.tagFilter);
    if (!note.tags.some((t) => ci(t) === tag || ci(t).startsWith(tag + "/"))) return false;
  }

  // Path filter
  if (parsed.pathFilter) {
    if (!ci(note.path).startsWith(ci(parsed.pathFilter))) return false;
  }

  // File filter (matches against filename/title)
  if (parsed.fileFilter) {
    const filter = ci(parsed.fileFilter);
    const filename = note.path.split("/").pop() ?? "";
    if (!ci(note.title).includes(filter) && !ci(filename).includes(filter)) return false;
  }

  // Content filter (matches against content only, not title)
  // Skip if content not loaded (lazy loading) — content search is handled by Rust backend
  if (parsed.contentFilter) {
    if (note.content && !ci(note.content).includes(ci(parsed.contentFilter))) return false;
    if (!note.content) return false; // content not loaded, can't match
  }

  // Text query (matches against title, path, and content if loaded)
  if (parsed.textQuery) {
    const q = ci(parsed.textQuery);
    const matchesTitle = ci(note.title).includes(q);
    const matchesPath = ci(note.path).includes(q);
    const matchesContent = note.content ? ci(note.content).includes(q) : false;
    if (!matchesTitle && !matchesPath && !matchesContent) return false;
  }

  return true;
}
