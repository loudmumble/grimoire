import { describe, it, expect } from "vitest";
import { parseGrimoireUri, findGrimoireUriInArgv } from "../uriProtocol";

describe("grimoire:// Custom URI Protocol Parser & Security Validator", () => {
  it("parses valid open, daily, and new URI actions", () => {
    expect(parseGrimoireUri("grimoire://open?file=Projects/roadmap.md&line=42")).toEqual({
      action: "open",
      vault: undefined,
      file: "Projects/roadmap.md",
      line: 42,
      page: undefined,
    });

    expect(parseGrimoireUri("grimoire://open?file=Papers/spec.pdf&page=9")).toEqual({
      action: "open",
      vault: undefined,
      file: "Papers/spec.pdf",
      line: undefined,
      page: 9,
    });

    expect(parseGrimoireUri("grimoire://daily?append=-%20Review%20PR")).toEqual({
      action: "daily",
      vault: undefined,
      append: "- Review PR",
    });

    expect(parseGrimoireUri("grimoire://new?title=Idea&folder=Inbox&content=Hello")).toEqual({
      action: "new",
      vault: undefined,
      title: "Idea",
      folder: "Inbox",
      content: "Hello",
    });
  });

  it("rejects non-grimoire schemes, path traversal, absolute paths, and unknown actions", () => {
    expect(parseGrimoireUri("https://grimoire.app/open?file=a.md")).toBeNull();
    expect(parseGrimoireUri("grimoire://open?file=../../etc/passwd")).toBeNull();
    expect(parseGrimoireUri("grimoire://open?file=/etc/passwd")).toBeNull();
    expect(parseGrimoireUri("grimoire://new?title=Bad&folder=../escape")).toBeNull();
    expect(parseGrimoireUri("grimoire://exec?cmd=rm")).toBeNull();
  });

  it("extracts grimoire:// URI from argv arrays", () => {
    expect(findGrimoireUriInArgv(["electron", ".", "grimoire://daily?append=hi"])).toBe("grimoire://daily?append=hi");
    expect(findGrimoireUriInArgv(["electron", "."])).toBeNull();
  });
});
