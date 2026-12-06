/**
 * Densify highlight.js output to approximate Prism / Obsidian coloring.
 *
 * highlight.js is intentionally coarser than Prism: for most languages it does
 * NOT wrap operators (`+ - = < > && …`), punctuation (`( ) [ ] { } , . : ;`),
 * or function-call identifiers in spans — they render as plain text, which
 * reads as "sparse" next to Obsidian.
 *
 * This post-processor walks the highlighted HTML and only rewrites text at
 * span-depth 0 — i.e. text that highlight.js itself left untokenized. Anything
 * already inside a `<span class="hljs-…">` (strings, comments, keywords,
 * numbers, params) is passed through verbatim, so we never corrupt a string
 * that contains a semicolon or an operator-looking character.
 *
 * The added classes (`hljs-operator`, `hljs-punctuation`, `hljs-title
 * function_`) are styled by the theme augment in `hljsTheme.ts`.
 */

const OP_CHARS = "+\\-*/%=!&|^~?";
const PUNCT_CHARS = "(){}\\[\\].,;:";

// Operator-equivalent HTML entities that hljs emits for `<`, `>`, `&`.
const ENTITY_OPERATORS = new Set(["&lt;", "&gt;", "&amp;"]);

interface Tok {
  type: "op" | "punct" | "id" | "fn" | "pass";
  text: string;
}

// One regex pass over a depth-0 text run. Order matters: entities are matched
// before bare operator characters so the `;` that terminates an entity such as
// `&quot;` is never mistaken for punctuation.
const TOKEN_RE = new RegExp(
  [
    "(&[a-zA-Z]+;|&#\\d+;)",          // 1: HTML entity (whole)
    "([A-Za-z_$][\\w$]*)",            // 2: identifier
    `([${OP_CHARS}]+)`,               // 3: operator run
    `([${PUNCT_CHARS}]+)`,            // 4: punctuation run
    "(\\s+)",                         // 5: whitespace
    "([\\s\\S])",                     // 6: any other single char
  ].join("|"),
  "g"
);

function tokenizeRun(s: string): Tok[] {
  const toks: Tok[] = [];
  let m: RegExpExecArray | null;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(s)) !== null) {
    if (m[1] !== undefined) {
      toks.push({ type: ENTITY_OPERATORS.has(m[1]) ? "op" : "pass", text: m[1] });
    } else if (m[2] !== undefined) {
      toks.push({ type: "id", text: m[2] });
    } else if (m[3] !== undefined) {
      toks.push({ type: "op", text: m[3] });
    } else if (m[4] !== undefined) {
      toks.push({ type: "punct", text: m[4] });
    } else {
      toks.push({ type: "pass", text: m[0] });
    }
  }
  return toks;
}

// Promote an identifier to a function call when the next non-whitespace token is
// punctuation that opens with `(` — matches Prism/Obsidian call-site coloring.
function markFunctionCalls(toks: Tok[]): void {
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].type !== "id") continue;
    let j = i + 1;
    while (j < toks.length && toks[j].type === "pass" && /^\s+$/.test(toks[j].text)) j++;
    if (j < toks.length && toks[j].type === "punct" && toks[j].text[0] === "(") {
      toks[i].type = "fn";
    }
  }
}

function emit(toks: Tok[]): string {
  let out = "";
  for (const t of toks) {
    switch (t.type) {
      case "op": out += `<span class="hljs-operator">${t.text}</span>`; break;
      case "punct": out += `<span class="hljs-punctuation">${t.text}</span>`; break;
      case "fn": out += `<span class="hljs-title function_">${t.text}</span>`; break;
      default: out += t.text; // id (non-call) and passthrough stay plain
    }
  }
  return out;
}

function enrichRun(s: string): string {
  const toks = tokenizeRun(s);
  markFunctionCalls(toks);
  return emit(toks);
}

export function enrichHljs(html: string): string {
  let out = "";
  let depth = 0;
  // Match any tag or a run of non-tag text. hljs only emits <span> tags.
  const re = /<[^>]*>|[^<]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const tok = m[0];
    if (tok[0] === "<") {
      if (/^<\s*\/\s*span/i.test(tok)) depth = Math.max(0, depth - 1);
      else if (/^<\s*span/i.test(tok)) depth++;
      out += tok;
    } else {
      out += depth === 0 ? enrichRun(tok) : tok;
    }
  }
  return out;
}
