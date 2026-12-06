/**
 * Dynamic template engine (Templater-style) for note + daily-note templates.
 *
 * Supports:
 *   {{title}} {{selection}} {{content}} {{filename}}
 *   {{date}} {{time}} {{datetime}}            — default formats
 *   {{date:YYYY-MM-DD}} {{time:HH:mm}}         — custom moment-like formats
 *   {{date+1d}} {{date-7d}} {{date+2w}} ...    — offsets (d/w/m/y)
 *   {{date:ddd, MMM D+1d}}                     — format + offset combined
 *   {{year}} {{month}} {{week}}
 *   {{cursor}}                                 — cursor placement marker
 *
 * Pure + unit-tested so the substitution contract can't silently regress.
 */

export interface TemplateVars {
  title?: string;
  selection?: string;
  content?: string;
  filename?: string;
  /** Optional arbitrary data object for {{path.to.field}} and {{#each items}}...{{/each}}. */
  data?: Record<string, unknown>;
  /** Base date; defaults to now. */
  now?: Date;
}

export interface TemplateResult {
  /** Processed text with {{cursor}} removed. */
  content: string;
  /** Character offset of {{cursor}} in `content`, or null if none. */
  cursorOffset: number | null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function pad(n: number, len = 2): string {
  return String(n).padStart(len, "0");
}

// Token alternation, ORDERED longest-first so "MMMM" matches before "MM"/"M".
// A single replace pass means a token's replacement (e.g. "January") is never
// re-scanned, so letters inside month/day names are safe.
const TOKEN_RE = /YYYY|YY|MMMM|MMM|MM|dddd|ddd|DD|HH|hh|mm|ss|A|a|M|D|H|h|m|s/g;

/** Format a date with a moment-like token string. */
export function formatDate(d: Date, fmt: string): string {
  const h12 = d.getHours() % 12 || 12;
  const map: Record<string, string> = {
    YYYY: String(d.getFullYear()),
    YY: pad(d.getFullYear() % 100),
    MMMM: MONTHS[d.getMonth()],
    MMM: MONTHS[d.getMonth()].slice(0, 3),
    MM: pad(d.getMonth() + 1),
    M: String(d.getMonth() + 1),
    dddd: DAYS[d.getDay()],
    ddd: DAYS[d.getDay()].slice(0, 3),
    DD: pad(d.getDate()),
    D: String(d.getDate()),
    HH: pad(d.getHours()),
    H: String(d.getHours()),
    hh: pad(h12),
    h: String(h12),
    mm: pad(d.getMinutes()),
    m: String(d.getMinutes()),
    ss: pad(d.getSeconds()),
    s: String(d.getSeconds()),
    A: d.getHours() < 12 ? "AM" : "PM",
    a: d.getHours() < 12 ? "am" : "pm",
  };
  return fmt.replace(TOKEN_RE, (tok) => map[tok] ?? tok);
}

/** Return YYYY-MM-DD in the user's local timezone (avoids UTC day rollover). */
export function localDateString(d: Date = new Date()): string {
  return formatDate(d, "YYYY-MM-DD");
}

function applyOffset(base: Date, sign: string, amount: number, unit: string): Date {
  const d = new Date(base.getTime());
  const n = sign === "-" ? -amount : amount;
  switch (unit) {
    case "d": d.setDate(d.getDate() + n); break;
    case "w": d.setDate(d.getDate() + n * 7); break;
    case "m": d.setMonth(d.getMonth() + n); break;
    case "y": d.setFullYear(d.getFullYear() + n); break;
  }
  return d;
}

const DEFAULT_FORMATS: Record<string, string> = {
  date: "YYYY-MM-DD",
  time: "HH:mm",
  datetime: "YYYY-MM-DD HH:mm",
};

function lookupPath(ctx: unknown, path: string): unknown {
  if (path === "this") return ctx;
  let cur: unknown = ctx;
  for (const part of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    if (part === "this") continue;
    // Guard against prototype traversal
    if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function replaceDateTokens(str: string, now: Date): string {
  return str
    .replace(
      /\{\{(date|time|datetime)(?::([^}+-][^}]*?))?(?:([+-])(\d+)([dwmy]))?\}\}/g,
      (_full, base: string, fmt: string | undefined, sign: string | undefined, amt: string | undefined, unit: string | undefined) => {
        const d = sign && amt && unit ? applyOffset(now, sign, Number(amt), unit) : now;
        return formatDate(d, fmt || DEFAULT_FORMATS[base]);
      },
    )
    .replace(/\{\{year\}\}/g, String(now.getFullYear()))
    .replace(/\{\{month\}\}/g, pad(now.getMonth() + 1))
    .replace(/\{\{week\}\}/g, String(isoWeek(now)));
}

function replaceDataFields(str: string, ctx: unknown, missingAsEmpty: boolean): string {
  return str.replace(/\{\{\s*([\w.$]+)\s*\}\}/g, (full, path: string) => {
    if (path === "cursor") return full;
    const val = lookupPath(ctx, path);
    if (val === undefined || val === null) return missingAsEmpty ? "" : full;
    return String(val);
  });
}

function expandEachBlocks(str: string, data: Record<string, unknown>, now: Date): string {
  return str.replace(
    /\{\{#each\s+([\w.$]+)\s*\}\}([\s\S]*?)\{\{\/each\}\}/g,
    (_full, path: string, body: string) => {
      const list = lookupPath(data, path);
      if (!Array.isArray(list) || list.length === 0) return "";
      return list
        .map((item) => {
          const withDates = replaceDateTokens(body, now);
          return replaceDataFields(withDates, item, true);
        })
        .join("");
    },
  );
}

/**
 * Render a template string against an arbitrary data object (for plugins and
 * data-driven note generators). Supports {{date:...}}, {{var}}, {{a.b.c}},
 * and {{#each items}}...{{this.name}}...{{/each}}. Missing fields render as "".
 */
export function renderTemplate(
  template: string,
  data: Record<string, unknown> = {},
  now: Date = new Date(),
): string {
  const expanded = expandEachBlocks(template, data, now);
  const withDates = replaceDateTokens(expanded, now);
  return replaceDataFields(withDates, data, true);
}

/** Process a template string. Returns the text and any {{cursor}} offset. */
export function processTemplate(template: string, vars: TemplateVars = {}): TemplateResult {
  const now = vars.now ?? new Date();
  let out = template;

  if (vars.data) {
    out = expandEachBlocks(out, vars.data, now);
  }

  out = replaceDateTokens(out, now);

  if (vars.title !== undefined) out = out.replace(/\{\{title\}\}/g, vars.title);
  if (vars.selection !== undefined) out = out.replace(/\{\{selection\}\}/g, vars.selection);
  if (vars.content !== undefined) out = out.replace(/\{\{content\}\}/g, vars.content);
  if (vars.filename !== undefined) out = out.replace(/\{\{filename\}\}/g, vars.filename);

  if (vars.data) {
    out = replaceDataFields(out, vars.data, true);
  }

  // {{cursor}} — first occurrence becomes the caret position; the rest are removed.
  const cursorIdx = out.indexOf("{{cursor}}");
  out = out.replace(/\{\{cursor\}\}/g, "");

  return { content: out, cursorOffset: cursorIdx === -1 ? null : cursorIdx };
}

function isoWeek(d: Date): number {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}
