import { describe, it, expect } from "vitest";
import { compareNames, sortNotes } from "../sort";
import type { Note } from "@/store";

function makeNote(title: string, updatedAt: number, createdAt: number): Note {
  return {
    id: title + ".md",
    title,
    content: "",
    path: title + ".md",
    tags: [],
    createdAt,
    updatedAt,
    wordCount: 0,
  };
}

describe("sortNotes", () => {
  const notes = [
    makeNote("Charlie", 300, 100),
    makeNote("Alice", 100, 300),
    makeNote("Bob", 200, 200),
  ];

  it("sorts by name ascending", () => {
    const result = sortNotes(notes, "name-asc");
    expect(result.map((n) => n.title)).toEqual(["Alice", "Bob", "Charlie"]);
  });

  it("sorts by name descending", () => {
    const result = sortNotes(notes, "name-desc");
    expect(result.map((n) => n.title)).toEqual(["Charlie", "Bob", "Alice"]);
  });

  it("sorts by modified newest first", () => {
    const result = sortNotes(notes, "modified-newest");
    expect(result.map((n) => n.title)).toEqual(["Charlie", "Bob", "Alice"]);
  });

  it("sorts by modified oldest first", () => {
    const result = sortNotes(notes, "modified-oldest");
    expect(result.map((n) => n.title)).toEqual(["Alice", "Bob", "Charlie"]);
  });

  it("sorts by created newest first", () => {
    const result = sortNotes(notes, "created-newest");
    expect(result.map((n) => n.title)).toEqual(["Alice", "Bob", "Charlie"]);
  });

  it("does not mutate the original array", () => {
    const original = [...notes];
    sortNotes(notes, "name-desc");
    expect(notes.map((n) => n.title)).toEqual(original.map((n) => n.title));
  });

  it("handles empty array", () => {
    expect(sortNotes([], "name-asc")).toEqual([]);
  });

  it("handles single element", () => {
    const single = [makeNote("Only", 100, 100)];
    expect(sortNotes(single, "name-asc")).toHaveLength(1);
  });

  it("case-insensitive name sort", () => {
    const mixed = [
      makeNote("banana", 100, 100),
      makeNote("Apple", 100, 100),
    ];
    const result = sortNotes(mixed, "name-asc");
    expect(result.map((n) => n.title)).toEqual(["Apple", "banana"]);
  });

  it("orders names exactly as localeCompare does", () => {
    const names = ["b", "B", "a", "Á", "ä", "z", "Note 10", "Note 2", "_x", "-x", "1", "émile", "Émile", "ß", "ss", "日本", ""];
    for (const a of names) {
      for (const b of names) {
        expect(Math.sign(compareNames(a, b))).toBe(Math.sign(a.localeCompare(b, undefined, { sensitivity: "base" })));
      }
    }
  });
});
