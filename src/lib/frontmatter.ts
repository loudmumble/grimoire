/**
 * Structured frontmatter (YAML) parsing/serialisation for the Properties editor.
 *
 * Handles arbitrary key/value properties with light type inference so the UI
 * can show the right widget (text, list, date, number, checkbox). Pure +
 * unit-tested — round-trip stability matters because frontmatter is rewritten
 * on every property edit.
 */

export type PropType = "text" | "list" | "date" | "number" | "checkbox";

export interface PropEntry {
  key: string;
  type: PropType;
  /** string for text/date/number/checkbox ("true"/"false"); string[] for list. */
  value: string | string[];
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function unquote(s: string): string {
  return s.trim().replace(/^['"]|['"]$/g, "");
}

function inferType(value: string): PropType {
  if (value === "true" || value === "false") return "checkbox";
  if (DATE_RE.test(value)) return "date";
  if (value !== "" && !isNaN(Number(value))) return "number";
  return "text";
}

/** Parse a note's frontmatter into typed property entries (order preserved). */
export function parseFrontmatterProps(content: string): { props: PropEntry[]; body: string; hasFrontmatter: boolean } {
  const m = content.match(FM_RE);
  if (!m) return { props: [], body: content, hasFrontmatter: false };

  const block = m[1].replace(/\r\n?/g, "\n");
  const lines = block.split("\n");
  const props: PropEntry[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = line.match(/^(\w[\w-]*):[ \t]*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const rawVal = kv[2].trim();

    // Inline list: key: [a, b]
    const inlineList = rawVal.match(/^\[(.*)\]$/);
    if (inlineList) {
      const items = inlineList[1].split(",").map((t) => unquote(t)).filter(Boolean);
      props.push({ key, type: "list", value: items });
      continue;
    }

    // Block list: key:\n  - a\n  - b
    if (rawVal === "") {
      const items: string[] = [];
      let j = i + 1;
      while (j < lines.length && /^[ \t]*-[ \t]+/.test(lines[j])) {
        items.push(unquote(lines[j].replace(/^[ \t]*-[ \t]+/, "")));
        j++;
      }
      if (items.length > 0) {
        props.push({ key, type: "list", value: items });
        i = j - 1;
        continue;
      }
      // empty value → text
      props.push({ key, type: "text", value: "" });
      continue;
    }

    const value = unquote(rawVal);
    props.push({ key, type: inferType(value), value });
  }

  return { props, body: content.slice(m[0].length), hasFrontmatter: true };
}

function needsQuote(s: string): boolean {
  return /[:#]/.test(s) || /^[\s]/.test(s) || /[\s]$/.test(s);
}

function serialiseValue(entry: PropEntry): string {
  if (entry.type === "list") {
    const items = Array.isArray(entry.value) ? entry.value : [];
    return `${entry.key}: [${items.map((t) => t.trim()).filter(Boolean).join(", ")}]`;
  }
  const v = Array.isArray(entry.value) ? entry.value.join(", ") : entry.value;
  if (entry.type === "checkbox") return `${entry.key}: ${v === "true" ? "true" : "false"}`;
  if (v === "") return `${entry.key}:`;
  return `${entry.key}: ${needsQuote(v) ? `"${v.replace(/"/g, '\\"')}"` : v}`;
}

/** Serialise typed properties back into a frontmatter block + body. */
export function serialiseFrontmatterProps(props: PropEntry[], body: string): string {
  const kept = props.filter((p) => p.key.trim() !== "");
  if (kept.length === 0) return body;
  const lines = ["---", ...kept.map(serialiseValue), "---", ""];
  return lines.join("\n") + body;
}

/** Default value for a freshly added property of a given type. */
export function defaultValueForType(type: PropType): string | string[] {
  switch (type) {
    case "list": return [];
    case "checkbox": return "false";
    case "date": return new Date().toISOString().slice(0, 10);
    case "number": return "0";
    default: return "";
  }
}
