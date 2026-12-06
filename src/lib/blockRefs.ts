/**
 * Block-level reference (`^block-id`), heading section (`#Heading`), and PDF page
 * (`#page=N`) parser & resolver for Obsidian-compatible wikilinks and embeds.
 */

export interface ParsedWikilink {
  target: string;
  heading?: string;
  blockId?: string;
  page?: number;
  alias?: string;
}

export interface HeadingInfo {
  text: string;
  level: number;
  line: number; // 1-indexed
}

export interface BlockInfo {
  blockId?: string;
  text: string;
  line: number; // 1-indexed
}

const BLOCK_ID_SUFFIX_RE = /\s+\^([a-zA-Z0-9-]+)\s*$/;

/**
 * Parse a wikilink interior such as:
 *   - `Design Doc#Architecture|Arch`
 *   - `Meeting#^action-1`
 *   - `Paper.pdf#page=12|p.12`
 */
export function parseWikilinkTarget(raw: string): ParsedWikilink {
  const pipeIdx = raw.indexOf("|");
  const alias = pipeIdx >= 0 ? raw.slice(pipeIdx + 1).trim() || undefined : undefined;
  const beforePipe = (pipeIdx >= 0 ? raw.slice(0, pipeIdx) : raw).trim();

  const hashIdx = beforePipe.indexOf("#");
  if (hashIdx < 0) {
    return { target: beforePipe, alias };
  }

  const target = beforePipe.slice(0, hashIdx).trim();
  const frag = beforePipe.slice(hashIdx + 1).trim();
  if (!frag) return { target, alias };

  if (frag.startsWith("^")) {
    const blockId = frag.slice(1).trim();
    return { target, blockId: blockId || undefined, alias };
  }

  const pageMatch = frag.match(/^page=(\d+)$/i);
  if (pageMatch) {
    const page = Math.max(1, parseInt(pageMatch[1], 10));
    return { target, page, alias };
  }

  return { target, heading: frag, alias };
}

/**
 * Extract all Markdown headings (`#`..`######`) with 1-indexed line numbers,
 * skipping fenced code blocks and YAML frontmatter.
 */
export function extractHeadings(markdown: string): HeadingInfo[] {
  const lines = markdown.split(/\r?\n/);
  const out: HeadingInfo[] = [];
  let inFence = false;
  let inFrontmatter = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === "---") inFrontmatter = false;
      continue;
    }
    if (/^```|^~~~/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const m = line.match(/^(#{1,6})\s+(.*)$/);
    if (m) {
      const text = m[2].replace(/\s+#+\s*$/, "").replace(BLOCK_ID_SUFFIX_RE, "").trim();
      if (text) out.push({ text, level: m[1].length, line: i + 1 });
    }
  }
  return out;
}

/**
 * Extract addressable blocks (paragraphs, list items, quotes) and any explicit
 * trailing `^block-id` anchors with 1-indexed line numbers.
 */
export function extractBlocks(markdown: string): BlockInfo[] {
  const lines = markdown.split(/\r?\n/);
  const out: BlockInfo[] = [];
  let inFence = false;
  let inFrontmatter = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---") inFrontmatter = false;
      continue;
    }
    if (/^```|^~~~/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;

    const idMatch = trimmed.match(BLOCK_ID_SUFFIX_RE);
    const blockId = idMatch?.[1];
    const cleanText = blockId ? trimmed.replace(BLOCK_ID_SUFFIX_RE, "").trim() : trimmed;
    if (cleanText || blockId) {
      out.push({ blockId, text: cleanText, line: i + 1 });
    }
  }
  return out;
}

/**
 * Resolve a `#Heading` reference to its section text and 1-indexed starting line.
 */
export function resolveHeadingSection(
  markdown: string,
  heading: string,
): { text: string; line: number } | null {
  const lines = markdown.split(/\r?\n/);
  const targetNorm = heading.trim().toLowerCase();
  let inSection = false;
  let depth = 0;
  let startLine = -1;
  const collected: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+(.*)$/);
    if (m) {
      const hText = m[2].replace(/\s+#+\s*$/, "").replace(BLOCK_ID_SUFFIX_RE, "").trim().toLowerCase();
      if (!inSection && hText === targetNorm) {
        inSection = true;
        depth = m[1].length;
        startLine = i + 1;
        continue;
      }
      if (inSection && m[1].length <= depth) break;
    }
    if (inSection) collected.push(lines[i]);
  }

  if (startLine < 0) return null;
  return { text: collected.join("\n").trim(), line: startLine };
}

/**
 * Resolve a `#^block-id` reference to the matching block's clean text and 1-indexed line.
 * Supports both inline trailing `Some text ^my-id` and standalone `^my-id` on the line
 * immediately following a paragraph or code block.
 */
export function resolveBlockById(
  markdown: string,
  blockId: string,
): { text: string; line: number } | null {
  const target = blockId.trim().toLowerCase();
  if (!target) return null;
  const lines = markdown.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    // Case 1: standalone ^block-id referring to preceding block
    if (trimmed.toLowerCase() === `^${target}`) {
      const prevLines: string[] = [];
      let j = i - 1;
      while (j >= 0 && lines[j].trim() === "") j--;
      while (j >= 0 && lines[j].trim() !== "") {
        prevLines.unshift(lines[j]);
        j--;
      }
      return { text: prevLines.join("\n").trim(), line: Math.max(1, j + 2) };
    }
    // Case 2: inline trailing `... ^block-id`
    const m = trimmed.match(BLOCK_ID_SUFFIX_RE);
    if (m && m[1].toLowerCase() === target) {
      const clean = trimmed.replace(BLOCK_ID_SUFFIX_RE, "").trim();
      return { text: clean, line: i + 1 };
    }
  }
  return null;
}

/**
 * Generate a unique 6-character alphanumeric block ID (e.g. `a7k3m9`).
 */
export function generateBlockId(existingIds: Iterable<string> = []): string {
  const used = new Set(Array.from(existingIds, (s) => s.toLowerCase()));
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  for (let attempt = 0; attempt < 100; attempt++) {
    let id = "";
    for (let i = 0; i < 6; i++) {
      id += chars[Math.floor(Math.random() * chars.length)];
    }
    if (!used.has(id)) return id;
  }
  return `b${Date.now().toString(36).slice(-5)}`;
}
