/**
 * Note metadata extraction — the vault-wide facts panels need (tags, tasks,
 * links, frontmatter, word count, snippet) WITHOUT holding every note's text
 * in memory. Notes are lazy-loaded, so `notes[].content` is "" for most notes;
 * vault-wide features read `noteMeta` instead (P1-1).
 *
 * KEEP IN SYNC with electron/ipc/noteMeta.ts (the Electron main process can't
 * import from src/). src/lib/__tests__/noteMeta.test.ts asserts both produce
 * identical output.
 */

export interface NoteTask {
  /** 0-based line number in the file. */
  line: number;
  text: string;
  done: boolean;
}

export interface NoteMeta {
  /** Frontmatter tags + inline #tags, de-duplicated, in first-seen order. */
  tags: string[];
  wordCount: number;
  tasks: NoteTask[];
  /** Wikilink and local Markdown link targets (without #heading/^block/|alias), in order, de-duplicated. */
  links: string[];
  /** Flat frontmatter scalars (lists joined with ", "). */
  frontmatter: Record<string, string>;
  /** Frontmatter `status`, lower-cased, or null. */
  status: string | null;
  /** First ~200 chars of the body (frontmatter stripped, whitespace collapsed). */
  snippet: string;
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const TASK_RE = /^\s*[-*+] \[([ xX])\] (.+)$/;
const LINK_RE = /!?\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const INLINE_TAG_RE = /(?:^|\s)#([a-zA-Z0-9_\-/]+)/g;

function unquote(v: string): string {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
}

function parseFrontmatter(fm: string): Record<string, string> {
  const out: Record<string, string> = {};
  let listKey: string | null = null;
  const listVals: string[] = [];
  const flush = () => {
    if (listKey !== null) out[listKey] = listVals.join(", ");
    listKey = null;
    listVals.length = 0;
  };
  for (const raw of fm.split(/\r?\n/)) {
    const item = raw.match(/^\s+-\s+(.*)$/);
    if (item && listKey !== null) { listVals.push(unquote(item[1])); continue; }
    const kv = raw.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    flush();
    const [, key, value] = kv;
    if (value === "") { listKey = key; continue; }
    if (value.startsWith("[") && value.endsWith("]")) {
      out[key] = value.slice(1, -1).split(",").map(unquote).filter(Boolean).join(", ");
    } else {
      out[key] = unquote(value);
    }
  }
  flush();
  return out;
}

function countWords(line: string): number {
  let count = 0;
  let inWord = false;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    // ASCII whitespace: space (32), tab (9), LF (10), VT (11), FF (12), CR (13)
    const isSpace = c === 32 || (c >= 9 && c <= 13) || c === 160;
    if (isSpace) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count++;
    }
  }
  return count;
}

function hasUriScheme(s: string): boolean {
  if (s.length < 2) return false;
  const c0 = s.charCodeAt(0);
  if (!((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122))) return false;
  for (let i = 1; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 58) return true; // ':'
    const ok =
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      (c >= 48 && c <= 57) ||
      c === 43 || // '+'
      c === 45 || // '-'
      c === 46;   // '.'
    if (!ok) return false;
  }
  return false;
}

function extractMarkdownLinks(line: string, addLink: (target: string) => void): void {
  let from = 0;
  while (from < line.length) {
    const closeIdx = line.indexOf("](", from);
    if (closeIdx === -1) break;
    from = closeIdx + 2;

    // Find the matching '[' for this ']'
    let openIdx = -1;
    let bracketDepth = 0;
    for (let i = closeIdx - 1; i >= 0; i--) {
      const ch = line.charCodeAt(i);
      if (ch === 93) bracketDepth++; // ']'
      else if (ch === 91) { // '['
        if (bracketDepth === 0) {
          openIdx = i;
          break;
        }
        bracketDepth--;
      }
    }
    if (openIdx === -1) continue;
    // Skip images ![alt](...) and wikilink brackets [[...]](...)
    if (openIdx > 0 && (line.charCodeAt(openIdx - 1) === 33 || line.charCodeAt(openIdx - 1) === 91)) continue;

    let pos = closeIdx + 2;
    while (pos < line.length && (line.charCodeAt(pos) === 32 || line.charCodeAt(pos) === 9)) pos++;
    if (pos >= line.length) continue;

    let rawTarget = "";
    if (line.charCodeAt(pos) === 60) { // '<'
      const gtIdx = line.indexOf(">", pos + 1);
      if (gtIdx === -1) continue;
      if (line.indexOf(")", gtIdx + 1) === -1) continue;
      rawTarget = line.slice(pos + 1, gtIdx).trim();
    } else {
      let end = pos;
      let parenDepth = 0;
      let closed = false;
      while (end < line.length) {
        const ch = line.charCodeAt(end);
        if (ch === 40) { // '('
          parenDepth++;
        } else if (ch === 41) { // ')'
          if (parenDepth === 0) {
            closed = true;
            break;
          }
          parenDepth--;
        } else if (ch === 32 || ch === 9) {
          break;
        }
        end++;
      }
      if (!closed && line.indexOf(")", end) === -1) continue;
      rawTarget = line.slice(pos, end).trim();
    }

    // Strip #heading and ?query
    let cut = rawTarget.length;
    const hashIdx = rawTarget.indexOf("#");
    if (hashIdx !== -1 && hashIdx < cut) cut = hashIdx;
    const queryIdx = rawTarget.indexOf("?");
    if (queryIdx !== -1 && queryIdx < cut) cut = queryIdx;
    const target = rawTarget.slice(0, cut).trim();

    if (!target || target.startsWith("//") || hasUriScheme(target)) continue;
    addLink(target);
  }
}

export function extractNoteMeta(content: string): NoteMeta {
  const tags: string[] = [];
  const seenTags = new Set<string>();
  const addTag = (t: string) => {
    if (t && !seenTags.has(t)) {
      seenTags.add(t);
      tags.push(t);
    }
  };

  let body = content;
  let frontmatter: Record<string, string> = {};
  let bodyStartLine = 0;
  if (content.startsWith("---")) {
    const fmMatch = content.match(FM_RE);
    if (fmMatch) {
      frontmatter = parseFrontmatter(fmMatch[1]);
      body = content.slice(fmMatch[0].length);
      for (let k = 0; k < fmMatch[0].length; k++) {
        if (fmMatch[0].charCodeAt(k) === 10) bodyStartLine++;
      }
      const fmTags = frontmatter["tags"] ?? frontmatter["tag"];
      if (fmTags) for (const t of fmTags.split(",")) addTag(t.trim().replace(/^#/, ""));
    }
  }

  const tasks: NoteTask[] = [];
  const links: string[] = [];
  const seenLinks = new Set<string>();
  const addLink = (target: string) => {
    if (target && !seenLinks.has(target)) {
      seenLinks.add(target);
      links.push(target);
    }
  };
  let wordCount = 0;
  let inCode = false;

  let lineStart = 0;
  let lineIdx = 0;
  const bodyLen = body.length;
  while (lineStart <= bodyLen) {
    let lineEnd = body.indexOf("\n", lineStart);
    const hasNewline = lineEnd !== -1;
    if (!hasNewline) lineEnd = bodyLen;
    const rawEnd = lineEnd > lineStart && body.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    const line = body.slice(lineStart, rawEnd);

    // Check fence toggle without allocating trimmed string unless ``` is present
    if (line.includes("```") && line.trimStart().startsWith("```")) {
      inCode = !inCode;
    } else if (!inCode && line.length > 0) {
      wordCount += countWords(line);
      if (line.includes("#")) {
        INLINE_TAG_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = INLINE_TAG_RE.exec(line)) !== null) addTag(m[1]);
      }
      if (line.includes("[")) {
        const t = TASK_RE.exec(line);
        if (t) tasks.push({ line: bodyStartLine + lineIdx, text: t[2], done: t[1] !== " " });
        if (line.includes("[[")) {
          LINK_RE.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = LINK_RE.exec(line)) !== null) {
            addLink(m[1].trim());
          }
        }
        if (line.includes("](")) {
          extractMarkdownLinks(line, addLink);
        }
      }
    }

    if (!hasNewline) break;
    lineStart = lineEnd + 1;
    lineIdx++;
  }

  const status = frontmatter["status"] ? frontmatter["status"].toLowerCase() : null;
  // Slice prefix first so long notes don't allocate a full-body collapsed string just to keep 200 chars.
  const snippet = body.slice(0, 1024).replace(/\s+/g, " ").trim().slice(0, 200);
  return { tags, wordCount, tasks, links, frontmatter, status, snippet };
}
