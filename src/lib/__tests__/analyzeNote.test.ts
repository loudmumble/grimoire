import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { stripAnalysisSection, upsertAnalysisSection, analyzeNoteContent } from "../analyzeNote";
import type { AIRoleConfig } from "../aiClient";

describe("analyzeNote helpers", () => {
  it("appends an AI Analysis section when none exists", () => {
    const out = upsertAnalysisSection("# Project Plan\n\nShip v1.", "- Key risk: scope creep.");
    expect(out).toBe("# Project Plan\n\nShip v1.\n\n## AI Analysis\n\n- Key risk: scope creep.\n");
  });

  it("replaces an existing AI Analysis section idempotently without duplicating it", () => {
    const initial = "# Project Plan\n\nShip v1.\n\n## AI Analysis\n\n- Old analysis\n";
    const out = upsertAnalysisSection(initial, "- Fresh analysis");
    expect(out).toBe("# Project Plan\n\nShip v1.\n\n## AI Analysis\n\n- Fresh analysis\n");
  });

  it("preserves subsequent headings below the AI Analysis section", () => {
    const initial = [
      "# Note",
      "",
      "Body text.",
      "",
      "## AI Analysis",
      "",
      "- Old point",
      "",
      "## Manual Follow-ups",
      "",
      "- Keep this item",
    ].join("\n");

    expect(stripAnalysisSection(initial)).toBe("# Note\n\nBody text.\n\n## Manual Follow-ups\n\n- Keep this item");
    expect(upsertAnalysisSection(initial, "- New point")).toBe(
      "# Note\n\nBody text.\n\n## AI Analysis\n\n- New point\n\n## Manual Follow-ups\n\n- Keep this item\n",
    );
  });
});

describe("analyzeNoteContent", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("strips prior AI Analysis before sending to the model and collects streamed output", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"message":{"content":"- Key point"},"done":false}\n'));
        controller.enqueue(encoder.encode('{"message":{"content":"\\n- Next step"},"done":true}\n'));
        controller.close();
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(stream, { status: 200 }));

    const cfg: AIRoleConfig = {
      provider: { type: "ollama", baseUrl: "http://localhost:11434", apiKey: "" },
      model: "llama3.2",
    };

    const result = await analyzeNoteContent(
      "# Architecture\n\nCore notes.\n\n## AI Analysis\n\n- Stale output",
      cfg,
      { title: "Architecture" },
    );

    expect(result).toBe("- Key point\n- Next step");
    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      messages: { role: string; content: string }[];
    };
    const userMsg = sentBody.messages.find((m) => m.role === "user")?.content ?? "";
    expect(userMsg).toContain("Core notes.");
    expect(userMsg).not.toContain("Stale output");
  });
});
