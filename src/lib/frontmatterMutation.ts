/**
 * Pure, lossless YAML frontmatter property updater for Interactive Bases /
 * editable query tables. Preserves exact property keys (including dotted keys
 * like `due.date`), replaces complete multiline YAML value spans cleanly, and
 * leaves unrelated frontmatter and note body verbatim.
 */

const VALID_YAML_KEY_RE = /^[a-zA-Z0-9_.-]+$/;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatYamlScalar(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '""';
  if (/^(true|false|null)$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return trimmed;
  if (/^\[.*\]$/.test(trimmed)) return trimmed;
  if (/[:#[\]{},&*?|>!'"%@`\n\r]/.test(trimmed) || trimmed.startsWith("-") || trimmed.startsWith(" ")) {
    return JSON.stringify(trimmed);
  }
  return trimmed;
}

export function isSupportedFrontmatterKey(key: string): boolean {
  return VALID_YAML_KEY_RE.test(key.trim());
}

/**
 * Update or insert a top-level YAML frontmatter property in `markdown`.
 * - Rejects unsupported key names rather than silently mangling them.
 * - Replaces the complete value span (including indented multiline block scalars
 *   or block sequences like `tags:\n  - old`) without leaving orphaned lines.
 */
export function updateFrontmatterProperty(
  markdown: string,
  key: string,
  newValue: string,
): string {
  const cleanKey = key.trim();
  if (!isSupportedFrontmatterKey(cleanKey)) {
    throw new Error(`Unsupported frontmatter key: "${key}"`);
  }

  const formattedVal = formatYamlScalar(newValue);
  const fmMatch = markdown.match(/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/);

  if (!fmMatch) {
    const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
    return `---${eol}${cleanKey}: ${formattedVal}${eol}---${eol}${eol}${markdown}`;
  }

  const [, openDelim, fmBody, closeDelim] = fmMatch;
  const rest = markdown.slice(fmMatch[0].length);
  const eol = fmBody.includes("\r\n") ? "\r\n" : "\n";
  const lines = fmBody.split(/\r?\n/);

  const keyRe = new RegExp(`^(${escapeRegExp(cleanKey)})\\s*:.*$`, "i");
  const nextLines: string[] = [];
  let replaced = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!replaced && keyRe.test(line)) {
      replaced = true;
      nextLines.push(`${cleanKey}: ${formattedVal}`);
      // Consume any continuation lines belonging to this key's multiline YAML value
      // (indented lines, block sequence items, or blank lines followed by indented lines)
      while (i + 1 < lines.length) {
        const peek = lines[i + 1];
        if (/^[ \t]+/.test(peek) || /^-\s+/.test(peek)) {
          i++;
          continue;
        }
        if (peek.trim() === "") {
          // Only consume blank line if another indented continuation follows
          let j = i + 2;
          while (j < lines.length && lines[j].trim() === "") j++;
          if (j < lines.length && (/^[ \t]+/.test(lines[j]) || /^-\s+/.test(lines[j]))) {
            i++;
            continue;
          }
        }
        break;
      }
      continue;
    }
    nextLines.push(line);
  }

  if (!replaced) {
    nextLines.push(`${cleanKey}: ${formattedVal}`);
  }

  return `${openDelim}${nextLines.join(eol)}${closeDelim}${rest}`;
}

/**
 * Escape a cell value per RFC 4180 CSV rules.
 */
export function escapeCsvCell(val: string): string {
  if (/[",\r\n]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}
