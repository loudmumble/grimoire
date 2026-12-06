import { describe, it, expect } from "vitest";
import {
  formatIngestedNote,
  sanitizeIngestFilename,
  sanitizeVaultFolder,
  USER_NOTES_MARKER,
} from "../connectors/ingestNote";

describe("ingestNote formatter", () => {
  it("sanitizes path traversal and illegal filename characters", () => {
    expect(sanitizeIngestFilename("../../etc/passwd: *bad*")).toBe("etc passwd bad");
    expect(sanitizeVaultFolder("../../outside/Plaud/", "Plaud")).toBe("outside/Plaud");
    expect(sanitizeVaultFolder("...", "Plaud")).toBe("...");
    expect(sanitizeVaultFolder("../..", "Plaud")).toBe("Plaud");
  });

  it("formats YAML frontmatter, summary, highlights, transcript, and audio embed", () => {
    const { relativePath, markdown } = formatIngestedNote({
      source: "plaud",
      externalId: "plaud-rec-123",
      title: "Q4 Planning: Sync",
      createdAt: "2026-12-01T15:00:00Z",
      folder: "Plaud",
      tags: ["meeting", "#roadmap"],
      speakers: ["Alice", "Bob"],
      durationSeconds: 3725,
      audioEmbedPath: "inbox/audio/q4.m4a",
      summary: "- Agreed on Q4 milestones",
      highlights: ["Launch Phase 1"],
      transcript: "Alice: Let's ship Phase 1.",
    });

    expect(relativePath).toBe("Plaud/2026-12-01 - Q4 Planning Sync.md");
    expect(markdown).toContain('title: "Q4 Planning: Sync"');
    expect(markdown).toContain("source: plaud");
    expect(markdown).toContain("external_id: plaud-rec-123");
    expect(markdown).toContain("tags: [plaud, meeting, roadmap]");
    expect(markdown).toContain("speakers: [Alice, Bob]");
    expect(markdown).toContain("duration: 1h 2m 5s");
    expect(markdown).toContain("![[inbox/audio/q4.m4a]]");
    expect(markdown).toContain("## Summary");
    expect(markdown).toContain("## Highlights");
    expect(markdown).toContain("## Transcript");
    expect(markdown).toContain(USER_NOTES_MARKER);
  });

  it("preserves user notes below USER_NOTES_MARKER on idempotent re-sync", () => {
    const first = formatIngestedNote({
      source: "plaud",
      externalId: "plaud-99",
      title: "Standup",
      createdAt: "2026-12-01T10:00:00Z",
      summary: "Old summary",
    });

    const userEdited = first.markdown + "\nMy personal follow-up action item!\n";
    const resynced = formatIngestedNote(
      {
        source: "plaud",
        externalId: "plaud-99",
        title: "Standup",
        createdAt: "2026-12-01T10:00:00Z",
        summary: "Updated summary from Plaud",
      },
      userEdited,
    );

    expect(resynced.markdown).toContain("Updated summary from Plaud");
    expect(resynced.markdown).not.toContain("Old summary");
    expect(resynced.markdown).toContain("My personal follow-up action item!");
  });
});
