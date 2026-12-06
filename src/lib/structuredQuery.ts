/**
 * Deterministic, local-only Dataview-style query engine over Grimoire's
 * in-memory `notes` + `noteMeta` index (no LLM calls, zero disk I/O).
 *
 * Supported fenced block languages:
 *   ```table     (or ```dataview starting with TABLE ...)
 *   ```list      (or ```dataview starting with LIST ...)
 *   ```tasks     (or ```dataview starting with TASK ...)
 *
 * Supported clauses (case-insensitive, one per line):
 *   COLUMNS status, priority, due
 *   FROM #project          (or FROM "Projects" / FROM folder/sub)
 *   WHERE status = "open"  (supports =, !=, >, >=, <, <=, contains; multiple WHERE lines ANDed)
 *   SORT updatedAt DESC    (or ASC; supports title, path, folder, updatedAt, createdAt, wordCount, or any frontmatter field)
 *   LIMIT 20
 */

import type { Note } from "@/store";
import type { NoteMeta } from "@/lib/noteMeta";

export type QueryKind = "table" | "list" | "tasks";

export interface WhereClause {
  field: string;
  op: "=" | "!=" | ">" | ">=" | "<" | "<=" | "contains";
  value: string;
}

export interface ParsedStructuredQuery {
  kind: QueryKind;
  columns: string[];
  fromTag?: string;
  fromFolder?: string;
  where: WhereClause[];
  sortField?: string;
  sortDir: "asc" | "desc";
  limit?: number;
}

export interface StructuredRow {
  noteId: string;
  title: string;
  path: string;
  values: Record<string, string>;
}

export interface StructuredTaskRow {
  noteId: string;
  noteTitle: string;
  line: number;
  text: string;
  done: boolean;
}

export interface StructuredQueryResult {
  kind: QueryKind;
  columns: string[];
  rows: StructuredRow[];
  tasks: StructuredTaskRow[];
  totalMatched: number;
}

function unquote(s: string): string {
  const trimmed = s.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseStructuredQuery(
  lang: string,
  body: string,
): ParsedStructuredQuery {
  const normLang = lang.toLowerCase().trim();
  let kind: QueryKind =
    normLang === "table"
      ? "table"
      : normLang === "tasks" || normLang === "task"
        ? "tasks"
        : "list";

  const columns: string[] = [];
  let fromTag: string | undefined;
  let fromFolder: string | undefined;
  const where: WhereClause[] = [];
  let sortField: string | undefined;
  let sortDir: "asc" | "desc" = "desc";
  let limit: number | undefined;

  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("//") && !l.startsWith("--"));

  for (const line of lines) {
    // Support Dataview-style leading TABLE col1, col2 / LIST / TASK
    const tableHead = line.match(/^TABLE(?:\s+(.+))?$/i);
    if (tableHead) {
      kind = "table";
      if (tableHead[1]) {
        for (const col of tableHead[1].split(",")) {
          const c = col.trim();
          if (c) columns.push(c);
        }
      }
      continue;
    }
    if (/^LIST\b/i.test(line)) {
      kind = "list";
      continue;
    }
    if (/^TASKS?\b/i.test(line)) {
      kind = "tasks";
      continue;
    }

    const colsMatch = line.match(/^COLUMNS\s+(.+)$/i);
    if (colsMatch) {
      for (const col of colsMatch[1].split(",")) {
        const c = col.trim();
        if (c) columns.push(c);
      }
      continue;
    }

    const fromMatch = line.match(/^FROM\s+(.+)$/i);
    if (fromMatch) {
      const target = unquote(fromMatch[1]);
      if (target.startsWith("#")) {
        fromTag = target.slice(1).toLowerCase();
      } else {
        fromFolder = target.replace(/^\/+|\/+$/g, "").toLowerCase();
      }
      continue;
    }

    const whereMatch = line.match(/^WHERE\s+(.+)$/i);
    if (whereMatch) {
      const exprs = whereMatch[1].split(/\s+AND\s+/i);
      for (const expr of exprs) {
        const m = expr.match(
          /^([a-zA-Z0-9_.-]+)\s*(=|!=|>=|<=|>|<|contains)\s*(.+)$/i,
        );
        if (m) {
          where.push({
            field: m[1].trim(),
            op: m[2].toLowerCase() as WhereClause["op"],
            value: unquote(m[3]),
          });
        }
      }
      continue;
    }

    const sortMatch = line.match(/^SORT\s+([a-zA-Z0-9_.-]+)(?:\s+(ASC|DESC))?$/i);
    if (sortMatch) {
      sortField = sortMatch[1].trim();
      sortDir = sortMatch[2]?.toLowerCase() === "asc" ? "asc" : "desc";
      continue;
    }

    const limitMatch = line.match(/^LIMIT\s+(\d+)$/i);
    if (limitMatch) {
      limit = Math.max(1, parseInt(limitMatch[1], 10));
      continue;
    }
  }

  return {
    kind,
    columns: columns.length > 0 ? columns : ["title", "tags", "updatedAt"],
    fromTag,
    fromFolder,
    where,
    sortField,
    sortDir,
    limit,
  };
}

function getFieldValue(note: Note, meta: NoteMeta | undefined, field: string): string {
  const key = field.toLowerCase();
  if (key === "title" || key === "name") return note.title;
  if (key === "path" || key === "file") return note.path;
  if (key === "folder") {
    const idx = note.path.lastIndexOf("/");
    return idx >= 0 ? note.path.slice(0, idx) : "";
  }
  if (key === "tags") {
    const tags = meta?.tags ?? note.tags ?? [];
    return tags.map((t) => `#${t}`).join(", ");
  }
  if (key === "wordcount" || key === "words") return String(note.wordCount ?? 0);
  if (key === "updatedat" || key === "updated" || key === "modified") {
    return note.updatedAt ? new Date(note.updatedAt).toISOString().slice(0, 10) : "";
  }
  if (key === "createdat" || key === "created") {
    return note.createdAt ? new Date(note.createdAt).toISOString().slice(0, 10) : "";
  }

  // Frontmatter lookup (case-insensitive)
  const fm = meta?.frontmatter;
  if (fm) {
    if (field in fm) return String(fm[field] ?? "");
    for (const [k, v] of Object.entries(fm)) {
      if (k.toLowerCase() === key) return String(v ?? "");
    }
  }
  return "";
}

function getNumericOrString(val: string): number | string {
  if (/^-?\d+(?:\.\d+)?$/.test(val.trim())) return Number(val);
  return val.toLowerCase();
}

function matchesWhere(
  note: Note,
  meta: NoteMeta | undefined,
  clause: WhereClause,
): boolean {
  const actual = getFieldValue(note, meta, clause.field);
  const aLow = actual.toLowerCase();
  const vLow = clause.value.toLowerCase();

  switch (clause.op) {
    case "=":
      return aLow === vLow;
    case "!=":
      return aLow !== vLow;
    case "contains":
      return aLow.includes(vLow);
    case ">":
    case ">=":
    case "<":
    case "<=": {
      const aNum = getNumericOrString(actual);
      const vNum = getNumericOrString(clause.value);
      if (typeof aNum === "number" && typeof vNum === "number") {
        if (clause.op === ">") return aNum > vNum;
        if (clause.op === ">=") return aNum >= vNum;
        if (clause.op === "<") return aNum < vNum;
        return aNum <= vNum;
      }
      if (clause.op === ">") return aLow > vLow;
      if (clause.op === ">=") return aLow >= vLow;
      if (clause.op === "<") return aLow < vLow;
      return aLow <= vLow;
    }
  }
}

export function executeStructuredQuery(
  query: ParsedStructuredQuery,
  notes: Note[],
  noteMeta: Map<string, NoteMeta>,
): StructuredQueryResult {
  // 1. Filter notes by FROM + WHERE (for tasks, non-task-specific WHERE clauses apply to note)
  const taskStatusWhere = query.where.find(
    (w) => w.field.toLowerCase() === "done" || w.field.toLowerCase() === "completed",
  );
  const noteWhere = query.where.filter((w) => w !== taskStatusWhere);

  const filteredNotes = notes.filter((note) => {
    const meta = noteMeta.get(note.id);
    if (query.fromFolder) {
      const lowerPath = note.path.toLowerCase();
      if (!lowerPath.startsWith(`${query.fromFolder}/`) && lowerPath !== query.fromFolder) {
        return false;
      }
    }
    if (query.fromTag) {
      const tags = (meta?.tags ?? note.tags ?? []).map((t) => t.toLowerCase());
      if (!tags.some((t) => t === query.fromTag || t.startsWith(`${query.fromTag}/`))) {
        return false;
      }
    }
    for (const w of noteWhere) {
      if (!matchesWhere(note, meta, w)) return false;
    }
    return true;
  });

  // 2. Sort
  const sortField = query.sortField ?? "updatedAt";
  const dir = query.sortDir === "asc" ? 1 : -1;
  const sortedNotes = [...filteredNotes].sort((a, b) => {
    if (sortField.toLowerCase() === "updatedat" || sortField.toLowerCase() === "updated") {
      return (a.updatedAt - b.updatedAt) * dir;
    }
    if (sortField.toLowerCase() === "createdat" || sortField.toLowerCase() === "created") {
      return (a.createdAt - b.createdAt) * dir;
    }
    if (sortField.toLowerCase() === "wordcount" || sortField.toLowerCase() === "words") {
      return ((a.wordCount ?? 0) - (b.wordCount ?? 0)) * dir;
    }
    const av = getFieldValue(a, noteMeta.get(a.id), sortField);
    const bv = getFieldValue(b, noteMeta.get(b.id), sortField);
    return av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" }) * dir;
  });

  if (query.kind === "tasks") {
    const allTasks: StructuredTaskRow[] = [];
    for (const note of sortedNotes) {
      const meta = noteMeta.get(note.id);
      if (!meta?.tasks?.length) continue;
      for (const t of meta.tasks) {
        if (taskStatusWhere) {
          const wantDone = taskStatusWhere.value.toLowerCase() === "true";
          const pass = taskStatusWhere.op === "!=" ? t.done !== wantDone : t.done === wantDone;
          if (!pass) continue;
        }
        allTasks.push({
          noteId: note.id,
          noteTitle: note.title,
          line: t.line,
          text: t.text,
          done: t.done,
        });
      }
    }
    const limited = query.limit ? allTasks.slice(0, query.limit) : allTasks;
    return {
      kind: "tasks",
      columns: [],
      rows: [],
      tasks: limited,
      totalMatched: allTasks.length,
    };
  }

  const limitedNotes = query.limit ? sortedNotes.slice(0, query.limit) : sortedNotes;
  const rows: StructuredRow[] = limitedNotes.map((note) => {
    const meta = noteMeta.get(note.id);
    const values: Record<string, string> = {};
    for (const col of query.columns) {
      values[col] = getFieldValue(note, meta, col);
    }
    return {
      noteId: note.id,
      title: note.title,
      path: note.path,
      values,
    };
  });

  return {
    kind: query.kind,
    columns: query.columns,
    rows,
    tasks: [],
    totalMatched: sortedNotes.length,
  };
}
