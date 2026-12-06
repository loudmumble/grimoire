import { describe, it, expect } from "vitest";
import { buildVaultRagPrompt } from "../ragPrompt";

describe("buildVaultRagPrompt", () => {
  it("instructs the model to admit no results when nothing is retrieved", () => {
    const p = buildVaultRagPrompt([]);
    expect(p).toMatch(/couldn't find anything relevant/i);
    expect(p).not.toContain("VAULT EXCERPTS");
  });

  it("embeds every retrieved note's title and content", () => {
    const p = buildVaultRagPrompt([
      { title: "Project Alpha", content: "Alpha uses Rust." },
      { title: "Meeting Notes", content: "Discussed timeline." },
    ]);
    expect(p).toContain("### Project Alpha");
    expect(p).toContain("Alpha uses Rust.");
    expect(p).toContain("### Meeting Notes");
    expect(p).toContain("Discussed timeline.");
    expect(p).toContain("--- VAULT EXCERPTS ---");
  });

  it("requires grounding + wikilink citation and forbids invention", () => {
    const p = buildVaultRagPrompt([{ title: "Alpha", content: "x" }]);
    expect(p).toMatch(/answer only using the note excerpts/i);
    expect(p).toContain("[[Alpha]]"); // citation example uses the first source title
    expect(p).toMatch(/do not invent facts/i);
  });
});
