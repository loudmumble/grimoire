import { describe, it, expect } from "vitest";
import { parseSearchQuery, matchesQuery } from "../searchParser";
import type { Note } from "@/store";

function makeNote(title: string, path: string, tags: string[] = [], content: string = ""): Note {
  return {
    id: path,
    title,
    content,
    path,
    tags,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    wordCount: 0,
  };
}

describe("VaultSearch query parsing", () => {
  it("parses plain text query", () => {
    const result = parseSearchQuery("hello world");
    expect(result.textQuery).toBe("hello world");
    expect(result.fileFilter).toBeFalsy();
    expect(result.tagFilter).toBeFalsy();
  });

  it("parses file filter", () => {
    const result = parseSearchQuery('file:"my note"');
    expect(result.fileFilter).toBe("my note");
  });

  it("parses tag filter", () => {
    const result = parseSearchQuery('tag:journal');
    expect(result.tagFilter).toBe("journal");
  });

  it("parses content filter", () => {
    const result = parseSearchQuery('content:"meeting notes"');
    expect(result.contentFilter).toBe("meeting notes");
  });

  it("parses path filter", () => {
    const result = parseSearchQuery('path:journal/');
    expect(result.pathFilter).toBe("journal/");
  });

  it("parses combined filters", () => {
    const result = parseSearchQuery('tag:draft file:"project" important');
    expect(result.tagFilter).toBe("draft");
    expect(result.fileFilter).toBe("project");
    expect(result.textQuery).toContain("important");
  });
});

describe("searchParser matchesQuery", () => {
  it("matches by title", () => {
    const note = makeNote("Meeting Notes", "meeting.md");
    const parsed = parseSearchQuery("meeting");
    expect(matchesQuery(note, parsed, false)).toBe(true);
  });

  it("matches by tag", () => {
    const note = makeNote("Daily Log", "daily.md", ["journal"]);
    const parsed = parseSearchQuery("tag:journal");
    expect(matchesQuery(note, parsed, false)).toBe(true);
  });

  it("matches by path prefix", () => {
    const note = makeNote("Notes", "journal/notes.md");
    const parsed = parseSearchQuery("path:journal/");
    expect(matchesQuery(note, parsed, false)).toBe(true);
  });

  it("is case insensitive by default", () => {
    const note = makeNote("Important Meeting", "meeting.md");
    const parsed = parseSearchQuery("important");
    expect(matchesQuery(note, parsed, false)).toBe(true);
  });

  it("respects case sensitive flag", () => {
    const note = makeNote("Important Meeting", "meeting.md");
    const parsed = parseSearchQuery("important");
    expect(matchesQuery(note, parsed, true)).toBe(false);
  });
});