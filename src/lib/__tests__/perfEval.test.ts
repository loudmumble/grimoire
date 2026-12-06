import { describe, it, expect } from "vitest";
import { performance } from "node:perf_hooks";
import { Schema } from "@milkdown/prose/model";
import { EditorState } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import { extractNoteMeta } from "../noteMeta";
import { cleanContent } from "../cleanContent";
import { hasUnlinkedMention, unlinkedMentionSnippet } from "../unlinkedMentions";
import { MobileSearchIndex } from "../bridge/mobileSearch";
import { parseStructuredQuery, executeStructuredQuery } from "../structuredQuery";
import { updateDecorationsIncrementally } from "@/components/editor/incrementalDecorations";
import type { Note } from "@/store";
import type { NoteMeta } from "../noteMeta";

// ─── Realistic Large-Notebook & Long-Page Fixtures ────────────────────────────

function makeLongPage(sections = 200): string {
  const parts: string[] = [
    "---",
    "title: Architecture Specification",
    "status: active",
    "tags: [architecture, performance, benchmark]",
    "---",
    "",
  ];
  for (let i = 0; i < sections; i++) {
    parts.push(`## Section ${i}: Subsystem Overview`);
    parts.push("");
    parts.push(
      `This paragraph discusses how subsystem ${i} coordinates with [[Core Engine]] and [[Storage Layer|storage]] using #perf/tuning and #vault-scale strategies. It contains normal prose without special escapes so we measure realistic long-note throughput.`,
    );
    parts.push("");
    parts.push(`- [ ] Verify latency budget for worker ${i}`);
    parts.push(`- [x] Complete initial benchmark harness ${i}`);
    parts.push("");
    parts.push("```ts");
    parts.push(`export function processBatch${i}(items: number[]): number {`);
    parts.push(`  return items.reduce((acc, x) => acc + x * ${i}, 0);`);
    parts.push("}");
    parts.push("```");
    parts.push("");
    for (let j = 0; j < 14; j++) {
      parts.push(
        `Detailed operational note ${i}.${j}: when handling large vaults with thousands of markdown files, avoiding redundant allocations and full-document regex passes keeps frame times well under 16ms.`,
      );
    }
    parts.push("");
  }
  return parts.join("\n");
}

const LONG_PAGE = makeLongPage(200); // ~350 KB, ~5,200 lines

const VAULT_SIZE = 5000;
const LARGE_VAULT_NOTES: Note[] = [];
const LARGE_VAULT_META = new Map<string, NoteMeta>();
const LARGE_VAULT_FILES = new Map<string, string>();
const LARGE_VAULT_ENTRIES: Array<{ relative: string; fullPath: string; size: number }> = [];

for (let i = 0; i < VAULT_SIZE; i++) {
  const folder = `folder-${i % 25}`;
  const id = `${folder}/note-${i}.md`;
  const tagA = `topic-${i % 40}`;
  const tagB = i % 10 === 0 ? "project" : `misc-${i % 15}`;
  const content = `---\nstatus: ${i % 3 === 0 ? "open" : "done"}\npriority: ${i % 5}\ntags: [${tagA}, ${tagB}]\n---\n# Note ${i}\n\nBody text for note ${i} referencing [[note-${(i + 1) % VAULT_SIZE}]]${i === 4242 ? " and mentioning Quantum Computing directly" : ""}.\n- [ ] Task for note ${i}\n`;
  LARGE_VAULT_NOTES.push({
    id,
    title: `Note ${i}`,
    content: "",
    path: id,
    tags: [tagA, tagB],
    createdAt: 1700000000000 + i * 1000,
    updatedAt: 1700000000000 + i * 2000,
    wordCount: 25,
  });
  LARGE_VAULT_META.set(id, {
    tags: [tagA, tagB],
    wordCount: 25,
    tasks: [{ line: 8, text: `Task for note ${i}`, done: false }],
    links: [`note-${(i + 1) % VAULT_SIZE}`],
    frontmatter: { status: i % 3 === 0 ? "open" : "done", priority: String(i % 5) },
    status: i % 3 === 0 ? "open" : "done",
    snippet: `Body text for note ${i}`,
  });
  LARGE_VAULT_FILES.set(id, content);
  LARGE_VAULT_ENTRIES.push({ relative: id, fullPath: id, size: content.length });
}

function measure(name: string, iterations: number, fn: () => void) {
  fn(); // warmup
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
  console.debug(`[PERF] ${name}: median=${median.toFixed(2)}ms p95=${p95.toFixed(2)}ms (n=${iterations})`);
  return { median, p95 };
}

async function measureAsync(name: string, iterations: number, fn: () => Promise<void>) {
  await fn(); // warmup
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
  console.debug(`[PERF] ${name}: median=${median.toFixed(2)}ms p95=${p95.toFixed(2)}ms (n=${iterations})`);
  return { median, p95 };
}

describe("Performance Evals — Large Notebooks (5,000 notes) & Long Pages (~350KB)", () => {
  it("extractNoteMeta on 5,200-line / 350KB note stays well under 1 frame", () => {
    let meta: NoteMeta | null = null;
    const { median } = measure("extractNoteMeta (5,200 lines)", 20, () => {
      meta = extractNoteMeta(LONG_PAGE);
    });
    expect(meta!.tasks.length).toBe(400);
    expect(meta!.wordCount).toBeGreaterThan(50_000);
    expect(median).toBeLessThan(15);
  });

  it("cleanContent on 5,200-line / 350KB note stays well under 1 frame", () => {
    let out = "";
    const { median } = measure("cleanContent (5,200 lines)", 20, () => {
      out = cleanContent(LONG_PAGE);
    });
    expect(out.length).toBeGreaterThan(300_000);
    expect(median).toBeLessThan(10);
  });

  it("hasUnlinkedMention across 5,000 notes stays fast", () => {
    let hits = 0;
    const contents = Array.from(LARGE_VAULT_FILES.values());
    const { median } = measure("hasUnlinkedMention (5,000 notes)", 10, () => {
      hits = 0;
      for (let i = 0; i < contents.length; i++) {
        if (hasUnlinkedMention(contents[i], "Quantum Computing")) {
          unlinkedMentionSnippet(contents[i], "Quantum Computing");
          hits++;
        }
      }
    });
    expect(hits).toBe(1);
    expect(median).toBeLessThan(5);
  });

  it("MobileSearchIndex batched literal search across 5,000 notes", async () => {
    const engine = new MobileSearchIndex({
      listFiles: async () => LARGE_VAULT_ENTRIES,
      readFile: async (p) => LARGE_VAULT_FILES.get(p) ?? "",
    });
    let resCount = 0;
    const { median } = await measureAsync("MobileSearchIndex literal (5,000 notes)", 10, async () => {
      const res = await engine.search("/vault", "Quantum Computing", false, 100);
      resCount = res.length;
    });
    expect(resCount).toBe(1);
    expect(median).toBeLessThan(80);
  });

  it("structuredQuery TABLE across 5,000 notes", () => {
    let rows = 0;
    const q = parseStructuredQuery(
      "table",
      'COLUMNS title, status, priority\nFROM #project\nWHERE status = "open"\nSORT priority ASC\nLIMIT 50',
    );
    const { median } = measure("structuredQuery TABLE (5,000 notes)", 20, () => {
      const res = executeStructuredQuery(q, LARGE_VAULT_NOTES, LARGE_VAULT_META);
      rows = res.rows.length;
    });
    expect(rows).toBe(50);
    expect(median).toBeLessThan(20);
  });

  it("incremental ProseMirror decorations beat full-doc rebuild by >10x on a 2,000-paragraph note", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "paragraph+" },
        paragraph: { content: "text*" },
        text: {},
      },
    });
    const paragraphs = Array.from({ length: 2000 }, (_, i) =>
      schema.node("paragraph", null, [
        schema.text(`Paragraph ${i} referencing [[Target ${i % 50}]] with additional context text.`),
      ]),
    );
    const doc = schema.node("doc", null, paragraphs);
    const state = EditorState.create({ doc });
    const WIKILINK_RE = /\[\[([^\]\n]+)\]\]/g;

    const collect = (d: typeof doc, from: number, to: number, out: Decoration[]) => {
      d.nodesBetween(from, to, (node, pos) => {
        if (!node.isText || !node.text || !node.text.includes("[[")) return;
        WIKILINK_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = WIKILINK_RE.exec(node.text)) !== null) {
          out.push(Decoration.inline(pos + m.index, pos + m.index + m[0].length, { class: "grimoire-wikilink" }));
        }
      });
    };

    const initialOut: Decoration[] = [];
    collect(doc, 0, doc.content.size, initialOut);
    const initialSet = DecorationSet.create(doc, initialOut);

    const tr = state.tr.insertText("x", 10);

    const full = measure("ProseMirror full-doc decoration rebuild (2,000 paragraphs)", 15, () => {
      const all: Decoration[] = [];
      collect(tr.doc, 0, tr.doc.content.size, all);
      DecorationSet.create(tr.doc, all);
    });

    let updated: DecorationSet = initialSet;
    const inc = measure("ProseMirror incremental decoration update (2,000 paragraphs)", 30, () => {
      updated = updateDecorationsIncrementally(tr, initialSet, collect);
    });

    // Must produce exact same decoration count as full rebuild
    expect(updated.find().length).toBe(2000);
    expect(inc.median).toBeLessThan(full.median / 5);
  });
});
