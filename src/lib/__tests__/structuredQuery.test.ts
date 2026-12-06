import { describe, it, expect } from "vitest";
import { parseStructuredQuery, executeStructuredQuery } from "../structuredQuery";
import type { Note } from "@/store";
import type { NoteMeta } from "../noteMeta";

const notes: Note[] = [
  {
    id: "Projects/alpha.md",
    title: "Alpha",
    content: "",
    path: "Projects/alpha.md",
    tags: ["project"],
    createdAt: 1000,
    updatedAt: 3000,
    wordCount: 120,
  },
  {
    id: "Projects/beta.md",
    title: "Beta",
    content: "",
    path: "Projects/beta.md",
    tags: ["project", "urgent"],
    createdAt: 2000,
    updatedAt: 5000,
    wordCount: 300,
  },
  {
    id: "Journal/day1.md",
    title: "Day 1",
    content: "",
    path: "Journal/day1.md",
    tags: ["daily"],
    createdAt: 1500,
    updatedAt: 4000,
    wordCount: 50,
  },
];

const noteMeta = new Map<string, NoteMeta>([
  [
    "Projects/alpha.md",
    {
      tags: ["project"],
      links: [],
      tasks: [{ line: 3, text: "Ship alpha", done: false }],
      frontmatter: { status: "open", priority: "2" },
      snippet: "",
      wordCount: 120,
      status: "open",
    },
  ],
  [
    "Projects/beta.md",
    {
      tags: ["project", "urgent"],
      links: [],
      tasks: [
        { line: 2, text: "Fix bug", done: true },
        { line: 4, text: "Write docs", done: false },
      ],
      frontmatter: { status: "done", priority: "1" },
      snippet: "",
      wordCount: 300,
      status: "done",
    },
  ],
  [
    "Journal/day1.md",
    {
      tags: ["daily"],
      links: [],
      tasks: [],
      frontmatter: { mood: "great" },
      snippet: "",
      wordCount: 50,
      status: null,
    },
  ],
]);

describe("structuredQuery", () => {
  it("parses and executes a TABLE query with FROM, WHERE, SORT, LIMIT", () => {
    const q = parseStructuredQuery(
      "table",
      `
      COLUMNS title, status, priority
      FROM "Projects"
      WHERE status = "open"
      SORT priority ASC
      LIMIT 5
      `,
    );
    const res = executeStructuredQuery(q, notes, noteMeta);
    expect(res.kind).toBe("table");
    expect(res.columns).toEqual(["title", "status", "priority"]);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].title).toBe("Alpha");
    expect(res.rows[0].values.status).toBe("open");
    expect(res.rows[0].values.priority).toBe("2");
  });

  it("filters by #tag and sorts DESC", () => {
    const q = parseStructuredQuery("list", "FROM #project\nSORT wordCount DESC");
    const res = executeStructuredQuery(q, notes, noteMeta);
    expect(res.kind).toBe("list");
    expect(res.rows.map((r) => r.title)).toEqual(["Beta", "Alpha"]);
  });

  it("executes tasks query and filters by done = false", () => {
    const q = parseStructuredQuery("tasks", "FROM #project\nWHERE done = false");
    const res = executeStructuredQuery(q, notes, noteMeta);
    expect(res.kind).toBe("tasks");
    expect(res.tasks.map((t) => t.text)).toEqual(["Write docs", "Ship alpha"]);
  });

  it("supports Dataview syntax in ```dataview blocks", () => {
    const q = parseStructuredQuery(
      "dataview",
      'TABLE status, priority\nFROM "Projects"\nSORT priority ASC',
    );
    const res = executeStructuredQuery(q, notes, noteMeta);
    expect(res.kind).toBe("table");
    expect(res.rows.map((r) => r.title)).toEqual(["Beta", "Alpha"]);
  });
});
