import { describe, it, expect } from "vitest";
import { hasUnlinkedMention, linkifyMentions, unlinkedMentionSnippet } from "../unlinkedMentions";

describe("hasUnlinkedMention", () => {
  it("detects a plain-text mention", () => {
    expect(hasUnlinkedMention("I love the Project plan.", "Project")).toBe(true);
  });
  it("ignores text already inside a wikilink", () => {
    expect(hasUnlinkedMention("See [[Project]] for details.", "Project")).toBe(false);
  });
  it("ignores mentions inside inline code and fenced code", () => {
    expect(hasUnlinkedMention("Run `Project build` now.", "Project")).toBe(false);
    expect(hasUnlinkedMention("```\nProject = 1\n```", "Project")).toBe(false);
  });
  it("requires a whole-word match", () => {
    expect(hasUnlinkedMention("These are my Projects today.", "Project")).toBe(false);
  });
  it("is case-insensitive", () => {
    expect(hasUnlinkedMention("the project rocks", "Project")).toBe(true);
  });
});

describe("linkifyMentions", () => {
  it("links a bare mention", () => {
    expect(linkifyMentions("The Project rocks.", "Project")).toBe("The [[Project]] rocks.");
  });
  it("links every occurrence", () => {
    expect(linkifyMentions("Project and Project.", "Project")).toBe("[[Project]] and [[Project]].");
  });
  it("leaves existing wikilinks untouched", () => {
    expect(linkifyMentions("[[Project]] and Project.", "Project")).toBe("[[Project]] and [[Project]].");
  });
  it("does not link inside inline or fenced code", () => {
    expect(linkifyMentions("Use `Project` here.", "Project")).toBe("Use `Project` here.");
    expect(linkifyMentions("```\nProject\n```", "Project")).toBe("```\nProject\n```");
  });
  it("preserves visible casing via an alias when it differs from the title", () => {
    expect(linkifyMentions("the project here", "Project")).toBe("the [[Project|project]] here");
  });
  it("does not link partial words", () => {
    expect(linkifyMentions("Projects are fun", "Project")).toBe("Projects are fun");
  });
  it("escapes regex-special characters in the title", () => {
    expect(linkifyMentions("see C++ today", "C++")).toBe("see [[C++]] today");
  });
});

describe("unlinkedMentionSnippet", () => {
  it("returns context around the first plain mention", () => {
    const snip = unlinkedMentionSnippet("Some intro text about the Project and more.", "Project");
    expect(snip).toContain("Project");
  });
  it("returns empty when there is no unlinked mention", () => {
    expect(unlinkedMentionSnippet("See [[Project]].", "Project")).toBe("");
  });
});
