import { describe, it, expect } from "vitest";
import { parseSearchQuery, matchesQuery } from "../searchParser";

describe("parseSearchQuery", () => {
  it("parses plain text query", () => {
    const result = parseSearchQuery("hello world");
    expect(result.textQuery).toBe("hello world");
    expect(result.fileFilter).toBeUndefined();
    expect(result.contentFilter).toBeUndefined();
    expect(result.tagFilter).toBeUndefined();
    expect(result.pathFilter).toBeUndefined();
  });

  it("parses file: operator with quotes", () => {
    const result = parseSearchQuery('file:"meeting notes"');
    expect(result.fileFilter).toBe("meeting notes");
    expect(result.textQuery).toBe("");
  });

  it("parses file: operator without quotes", () => {
    const result = parseSearchQuery("file:readme");
    expect(result.fileFilter).toBe("readme");
    expect(result.textQuery).toBe("");
  });

  it("parses content: operator", () => {
    const result = parseSearchQuery('content:"important idea"');
    expect(result.contentFilter).toBe("important idea");
  });

  it("parses tag: operator", () => {
    const result = parseSearchQuery('tag:"journal"');
    expect(result.tagFilter).toBe("journal");
  });

  it("parses path: operator", () => {
    const result = parseSearchQuery("path:projects/");
    expect(result.pathFilter).toBe("projects/");
  });

  it("parses combined operators with text", () => {
    const result = parseSearchQuery('tag:"work" content:"deadline" meeting');
    expect(result.tagFilter).toBe("work");
    expect(result.contentFilter).toBe("deadline");
    expect(result.textQuery).toBe("meeting");
  });

  it("handles empty query", () => {
    const result = parseSearchQuery("");
    expect(result.textQuery).toBe("");
  });
});

describe("matchesQuery", () => {
  const note = {
    title: "Meeting Notes",
    path: "projects/meetings/standup.md",
    content: "Discussed the deadline for Q4 release.\nAction items: finish tests.",
    tags: ["work", "meetings"],
  };

  it("matches plain text in title", () => {
    const parsed = parseSearchQuery("Meeting");
    expect(matchesQuery(note, parsed)).toBe(true);
  });

  it("matches plain text in content", () => {
    const parsed = parseSearchQuery("deadline");
    expect(matchesQuery(note, parsed)).toBe(true);
  });

  it("does not match unrelated text", () => {
    const parsed = parseSearchQuery("vacation");
    expect(matchesQuery(note, parsed)).toBe(false);
  });

  it("matches file: filter against title", () => {
    const parsed = parseSearchQuery('file:"Meeting"');
    expect(matchesQuery(note, parsed)).toBe(true);
  });

  it("matches file: filter against filename", () => {
    const parsed = parseSearchQuery('file:"standup"');
    expect(matchesQuery(note, parsed)).toBe(true);
  });

  it("rejects file: filter when no match", () => {
    const parsed = parseSearchQuery('file:"readme"');
    expect(matchesQuery(note, parsed)).toBe(false);
  });

  it("matches content: filter", () => {
    const parsed = parseSearchQuery('content:"deadline"');
    expect(matchesQuery(note, parsed)).toBe(true);
  });

  it("rejects content: filter when only in title", () => {
    const parsed = parseSearchQuery('content:"Meeting Notes"');
    // "Meeting Notes" appears in content first line as heading? No, content is different.
    // Title is "Meeting Notes" but content doesn't contain "Meeting Notes" exactly
    expect(matchesQuery(note, parsed)).toBe(false);
  });

  it("matches tag: filter", () => {
    const parsed = parseSearchQuery('tag:"work"');
    expect(matchesQuery(note, parsed)).toBe(true);
  });

  it("rejects wrong tag", () => {
    const parsed = parseSearchQuery('tag:"personal"');
    expect(matchesQuery(note, parsed)).toBe(false);
  });

  it("matches path: filter", () => {
    const parsed = parseSearchQuery("path:projects/");
    expect(matchesQuery(note, parsed)).toBe(true);
  });

  it("rejects wrong path", () => {
    const parsed = parseSearchQuery("path:archive/");
    expect(matchesQuery(note, parsed)).toBe(false);
  });

  it("combines multiple filters (AND logic)", () => {
    const parsed = parseSearchQuery('tag:"work" deadline');
    expect(matchesQuery(note, parsed)).toBe(true);

    const parsed2 = parseSearchQuery('tag:"personal" deadline');
    expect(matchesQuery(note, parsed2)).toBe(false);
  });
});
