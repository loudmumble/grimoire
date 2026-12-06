import { describe, it, expect } from "vitest";
import { updateFrontmatterProperty, escapeCsvCell } from "../frontmatterMutation";

describe("Interactive Bases Frontmatter Mutation & CSV Export", () => {
  it("updates an existing frontmatter property in-place without disturbing other fields or body", () => {
    const md = "---\ntitle: Roadmap\nstatus: draft\npriority: 2\n---\n\n# Roadmap\nBody stays intact.\n";
    const updated = updateFrontmatterProperty(md, "status", "done");
    expect(updated).toBe("---\ntitle: Roadmap\nstatus: done\npriority: 2\n---\n\n# Roadmap\nBody stays intact.\n");
  });

  it("inserts a new property into existing frontmatter and escapes YAML special chars", () => {
    const md = "---\ntitle: Spec\n---\n\nHello";
    const updated = updateFrontmatterProperty(md, "owner", "Alice: Lead");
    expect(updated).toContain('owner: "Alice: Lead"');
    expect(updated).toContain("Hello");
  });

  it("prepends YAML frontmatter cleanly when the note has none", () => {
    const md = "# Plain Note\nContent here.";
    const updated = updateFrontmatterProperty(md, "status", "active");
    expect(updated).toBe("---\nstatus: active\n---\n\n# Plain Note\nContent here.");
  });

  it("escapes CSV cells per RFC 4180", () => {
    expect(escapeCsvCell("plain")).toBe("plain");
    expect(escapeCsvCell('a, "b"')).toBe('"a, ""b"""');
  });

  it("replaces complete multiline YAML block sequences without leaving orphaned items", () => {
    const md = "---\ntitle: Spec\ntags:\n  - old\n  - legacy\nstatus: open\n---\n\nBody";
    const updated = updateFrontmatterProperty(md, "tags", "[new]");
    expect(updated).toBe("---\ntitle: Spec\ntags: [new]\nstatus: open\n---\n\nBody");
    expect(updated).not.toContain("- old");
    expect(updated).not.toContain("- legacy");
  });

  it("preserves exact dotted property keys without colliding with stripped names", () => {
    const md = "---\ndue.date: 2026-01-01\nduedate: keep\n---\n\nBody";
    const updated = updateFrontmatterProperty(md, "due.date", "2026-12-31");
    expect(updated).toContain("due.date: 2026-12-31");
    expect(updated).toContain("duedate: keep");
    expect(() => updateFrontmatterProperty(md, "bad key!", "x")).toThrow(/Unsupported frontmatter key/);
  });
});
