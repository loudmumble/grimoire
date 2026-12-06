import { describe, it, expect } from "vitest";
import {
  parseWikilinkTarget,
  extractHeadings,
  extractBlocks,
  resolveHeadingSection,
  resolveBlockById,
  generateBlockId,
} from "../blockRefs";

const SAMPLE_MD = `---
title: Architecture
---

# Overview

Intro paragraph with anchor. ^intro-1

\`\`\`md
# Not A Heading Inside Code
\`\`\`

## Storage Layer

Atomic writes keep data safe. ^storage-atom

### Sub-detail

More details here.

## Search Engine

Fast indexed search.
^search-fast
`;

describe("Block-Level References & Heading Deep-Linking", () => {
  it("parses note, #Heading, #^block-id, #page=N, and |alias fragments", () => {
    expect(parseWikilinkTarget("Design Doc#Storage Layer|Storage")).toEqual({
      target: "Design Doc",
      heading: "Storage Layer",
      alias: "Storage",
    });
    expect(parseWikilinkTarget("Design Doc#^intro-1")).toEqual({
      target: "Design Doc",
      blockId: "intro-1",
      alias: undefined,
    });
    expect(parseWikilinkTarget("Papers/Attention.pdf#page=7|Fig 2")).toEqual({
      target: "Papers/Attention.pdf",
      page: 7,
      alias: "Fig 2",
    });
  });

  it("extracts headings while skipping frontmatter and fenced code blocks", () => {
    const headings = extractHeadings(SAMPLE_MD);
    expect(headings.map((h) => h.text)).toEqual([
      "Overview",
      "Storage Layer",
      "Sub-detail",
      "Search Engine",
    ]);
    expect(headings[1].level).toBe(2);
  });

  it("resolves heading sections up to the next sibling heading", () => {
    const sec = resolveHeadingSection(SAMPLE_MD, "Storage Layer");
    expect(sec).not.toBeNull();
    expect(sec!.text).toContain("Atomic writes keep data safe.");
    expect(sec!.text).toContain("More details here.");
    expect(sec!.text).not.toContain("Fast indexed search.");
  });

  it("resolves both inline and standalone ^block-id anchors and generates unique IDs", () => {
    const inline = resolveBlockById(SAMPLE_MD, "storage-atom");
    expect(inline?.text).toBe("Atomic writes keep data safe.");
    expect(inline?.line).toBeGreaterThan(10);

    const standalone = resolveBlockById(SAMPLE_MD, "search-fast");
    expect(standalone?.text).toBe("Fast indexed search.");

    const blocks = extractBlocks(SAMPLE_MD);
    expect(blocks.some((b) => b.blockId === "intro-1")).toBe(true);

    const id = generateBlockId(["abc123"]);
    expect(id).toMatch(/^[a-z0-9]{6}$/);
    expect(id).not.toBe("abc123");
  });
});
