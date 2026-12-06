import { describe, it, expect } from "vitest";
import { processTemplate, formatDate, renderTemplate } from "../templateEngine";

// Fixed reference: 2026-01-15 09:05:03 (local) — a Thursday.
const NOW = new Date(2026, 0, 15, 9, 5, 3);

describe("formatDate", () => {
  it("substitutes moment-like tokens", () => {
    expect(formatDate(NOW, "YYYY-MM-DD")).toBe("2026-01-15");
    expect(formatDate(NOW, "HH:mm:ss")).toBe("09:05:03");
    expect(formatDate(NOW, "YY")).toBe("26");
  });
  it("does not re-substitute letters inside month/day names", () => {
    // "MMMM" → January; the 'm'/'M' tokens must not corrupt it.
    expect(formatDate(NOW, "MMMM")).toBe("January");
    expect(formatDate(NOW, "dddd")).toBe("Thursday");
  });
});

describe("processTemplate — dates", () => {
  it("default date/time/datetime", () => {
    expect(processTemplate("{{date}}", { now: NOW }).content).toBe("2026-01-15");
    expect(processTemplate("{{time}}", { now: NOW }).content).toBe("09:05");
    expect(processTemplate("{{datetime}}", { now: NOW }).content).toBe("2026-01-15 09:05");
  });
  it("custom format", () => {
    expect(processTemplate("{{date:YYYY/MM/DD}}", { now: NOW }).content).toBe("2026/01/15");
  });
  it("offsets shift the date", () => {
    expect(processTemplate("{{date+1d}}", { now: NOW }).content).toBe("2026-01-16");
    expect(processTemplate("{{date-7d}}", { now: NOW }).content).toBe("2026-01-08");
    expect(processTemplate("{{date+1m}}", { now: NOW }).content).toBe("2026-02-15");
  });
  it("format + offset combined", () => {
    expect(processTemplate("{{date:YYYY-MM-DD+1d}}", { now: NOW }).content).toBe("2026-01-16");
  });
});

describe("processTemplate — variables", () => {
  it("substitutes title/selection/content/filename", () => {
    const r = processTemplate("# {{title}}\n{{selection}}", { title: "My Note", selection: "hi", now: NOW });
    expect(r.content).toBe("# My Note\nhi");
  });
  it("year/month/week", () => {
    expect(processTemplate("{{year}}-{{month}}", { now: NOW }).content).toBe("2026-01");
  });
});

describe("processTemplate — cursor", () => {
  it("reports the cursor offset and removes the marker", () => {
    const r = processTemplate("Hello {{cursor}}world", { now: NOW });
    expect(r.content).toBe("Hello world");
    expect(r.cursorOffset).toBe(6);
  });
  it("returns null offset when there is no cursor marker", () => {
    expect(processTemplate("no cursor here", { now: NOW }).cursorOffset).toBeNull();
  });
});

describe("renderTemplate & {{#each}}", () => {
  it("renders dot-paths, dates, and {{#each}} list blocks", () => {
    const tpl = [
      "# {{project.name}} ({{date:YYYY-MM-DD}})",
      "{{#each items}}- {{this.name}}: {{status}}\n{{/each}}",
      "Missing: [{{nonexistent}}]",
    ].join("\n");
    const out = renderTemplate(
      tpl,
      {
        project: { name: "Grimoire" },
        items: [
          { name: "API", status: "ok" },
          { name: "UI", status: "ready" },
        ],
      },
      NOW,
    );
    expect(out).toBe("# Grimoire (2026-01-15)\n- API: ok\n- UI: ready\n\nMissing: []");
  });

  it("supports primitive {{#each}} items via {{this}} and blocks prototype traversal", () => {
    const out = renderTemplate(
      "{{#each tags}}#{{this}} {{/each}}|{{constructor}}|{{__proto__}}",
      { tags: ["alpha", "beta"] },
      NOW,
    );
    expect(out).toBe("#alpha #beta ||");
  });

  it("works inside processTemplate when vars.data is supplied while preserving {{cursor}}", () => {
    const r = processTemplate("Host: {{host.name}} {{cursor}}", {
      data: { host: { name: "node-1" } },
      now: NOW,
    });
    expect(r.content).toBe("Host: node-1 ");
    expect(r.cursorOffset).toBe(13);
  });
});
