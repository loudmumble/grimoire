import { describe, it, expect } from "vitest";
import { findBacklinkIndex, findUnlinkedMentionIndex, snippetAround } from "../linkScan";

describe("findBacklinkIndex", () => {
  it("matches plain, alias, heading, block and embed links case-insensitively", () => {
    expect(findBacklinkIndex("see [[My Note]]", "my note")).toBe(4);
    expect(findBacklinkIndex("[[My Note|alias]]", "My Note")).toBe(0);
    expect(findBacklinkIndex("x [[My Note#Part]]", "My Note")).toBe(2);
    expect(findBacklinkIndex("x [[My Note^abc]]", "My Note")).toBe(2);
    expect(findBacklinkIndex("![[My Note]]", "My Note")).toBe(1);
    expect(findBacklinkIndex("[[My Note.md]]", "My Note")).toBe(0);
  });

  it("matches [[folder/Note]] when it leads to the note", () => {
    expect(findBacklinkIndex("[[projects/Plan]]", "Plan", "projects/Plan.md")).toBe(0);
    expect(findBacklinkIndex("[[Plan]]", "Plan", "projects/Plan.md")).toBe(0);
    expect(findBacklinkIndex("[[other/Plan]]", "Plan", "projects/Plan.md")).toBe(-1);
    // Without a known path, any folder link ending in the title counts.
    expect(findBacklinkIndex("[[other/Plan]]", "Plan")).toBe(0);
  });

  it("does not match other notes", () => {
    expect(findBacklinkIndex("[[My Notes]]", "My Note")).toBe(-1);
    expect(findBacklinkIndex("no links", "My Note")).toBe(-1);
  });
});

describe("findUnlinkedMentionIndex", () => {
  it("finds plain mentions but not linked or code ones", () => {
    expect(findUnlinkedMentionIndex("I like Rust a lot", "rust")).toBe(7);
    expect(findUnlinkedMentionIndex("[[Rust]] only", "Rust")).toBe(-1);
    expect(findUnlinkedMentionIndex("`Rust` code", "Rust")).toBe(-1);
    expect(findUnlinkedMentionIndex("Rusty", "Rust")).toBe(-1);
    expect(findUnlinkedMentionIndex("ab", "ab")).toBe(-1);
  });
});

describe("snippetAround", () => {
  it("adds ellipses and flattens newlines", () => {
    const s = snippetAround("a".repeat(60) + "\nTARGET\n" + "b".repeat(60), 61, 6);
    expect(s.startsWith("…")).toBe(true);
    expect(s).toContain("TARGET");
    expect(s.includes("\n")).toBe(false);
  });
});
