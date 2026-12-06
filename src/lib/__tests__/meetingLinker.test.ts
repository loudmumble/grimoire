import { describe, it, expect } from "vitest";
import {
  findMatchingRecordingsForMeeting,
  findMatchingMeetingsForRecording,
  appendRecordingLinksToMeeting,
} from "../connectors/meetingLinker";
import type { Note } from "@/store";
import type { NoteMeta } from "../noteMeta";

const notes: Note[] = [
  {
    id: "Plaud/2026-12-01 - Q4 Roadmap Sync.md",
    title: "Q4 Roadmap Sync",
    content: "",
    path: "Plaud/2026-12-01 - Q4 Roadmap Sync.md",
    tags: ["plaud"],
    createdAt: new Date("2026-12-01T16:05:00Z").getTime(),
    updatedAt: new Date("2026-12-01T16:05:00Z").getTime(),
    wordCount: 400,
  },
  {
    id: "Notes/unrelated.md",
    title: "Random Idea",
    content: "",
    path: "Notes/unrelated.md",
    tags: [],
    createdAt: new Date("2026-12-01T16:02:00Z").getTime(),
    updatedAt: new Date("2026-12-01T16:02:00Z").getTime(),
    wordCount: 50,
  },
];

const noteMeta = new Map<string, NoteMeta>([
  [
    "Plaud/2026-12-01 - Q4 Roadmap Sync.md",
    {
      tags: ["plaud"],
      links: [],
      tasks: [],
      frontmatter: { source: "plaud", created: "2026-12-01T16:05:00Z" },
      snippet: "",
      wordCount: 400,
      status: null,
    },
  ],
  [
    "Notes/unrelated.md",
    {
      tags: [],
      links: [],
      tasks: [],
      frontmatter: {},
      snippet: "",
      wordCount: 50,
      status: null,
    },
  ],
]);

describe("Meeting-to-Plaud Auto-Linker", () => {
  it("matches Plaud recordings within ±45m of the meeting start and ignores non-recording notes", () => {
    const matches = findMatchingRecordingsForMeeting(
      "Q4 Roadmap Sync",
      "2026-12-01T16:00:00Z",
      notes,
      noteMeta,
    );
    expect(matches).toHaveLength(1);
    expect(matches[0].noteId).toBe("Plaud/2026-12-01 - Q4 Roadmap Sync.md");
    expect(matches[0].reason).toBe("time-window");
    expect(matches[0].deltaMinutes).toBe(5);
  });

  it("appends recording wikilinks idempotently without duplicating existing links", () => {
    const matches = findMatchingRecordingsForMeeting(
      "Q4 Roadmap Sync",
      "2026-12-01T16:00:00Z",
      notes,
      noteMeta,
    );
    const base = "# Q4 Roadmap Sync\n\n## Action Items\n- [ ] Ship\n";
    const once = appendRecordingLinksToMeeting(base, matches);
    expect(once).toContain("## Related Recordings");
    expect(once).toContain("[[Plaud/2026-12-01 - Q4 Roadmap Sync|Q4 Roadmap Sync]]");

    const twice = appendRecordingLinksToMeeting(once, matches);
    expect(twice).toBe(once);
  });

  it("matches existing calendar meeting notes in reverse when a Plaud recording arrives later", () => {
    const meetingNotes: Note[] = [
      {
        id: "Meetings/2026-12-01 - Q4 Roadmap Sync.md",
        title: "Q4 Roadmap Sync",
        content: "",
        path: "Meetings/2026-12-01 - Q4 Roadmap Sync.md",
        tags: ["meeting"],
        createdAt: new Date("2026-12-01T16:00:00Z").getTime(),
        updatedAt: new Date("2026-12-01T16:00:00Z").getTime(),
        wordCount: 80,
      },
      ...notes,
    ];
    const meta = new Map(noteMeta);
    meta.set("Meetings/2026-12-01 - Q4 Roadmap Sync.md", {
      tags: ["meeting"],
      links: [],
      tasks: [],
      frontmatter: { source: "calendar", created: "2026-12-01T16:00:00Z" },
      snippet: "",
      wordCount: 80,
      status: null,
    });

    const matches = findMatchingMeetingsForRecording(
      "Q4 Roadmap Sync",
      "2026-12-01T16:07:00Z",
      meetingNotes,
      meta,
    );
    expect(matches).toHaveLength(1);
    expect(matches[0].path).toBe("Meetings/2026-12-01 - Q4 Roadmap Sync.md");
    expect(matches[0].reason).toBe("time-window");
  });

  it("never treats another Plaud recording tagged #meeting as a meeting candidate", () => {
    const plaudWithMeetingTag: Note[] = [
      {
        id: "Plaud/2026-12-01 - Standup.md",
        title: "Standup",
        content: "",
        path: "Plaud/2026-12-01 - Standup.md",
        tags: ["plaud", "meeting"],
        createdAt: new Date("2026-12-01T16:00:00Z").getTime(),
        updatedAt: new Date("2026-12-01T16:00:00Z").getTime(),
        wordCount: 200,
      },
    ];
    const meta = new Map<string, NoteMeta>([
      [
        "Plaud/2026-12-01 - Standup.md",
        {
          tags: ["plaud", "meeting"],
          links: [],
          tasks: [],
          frontmatter: { source: "plaud", created: "2026-12-01T16:00:00Z" },
          snippet: "",
          wordCount: 200,
          status: null,
        },
      ],
    ]);

    const matches = findMatchingMeetingsForRecording(
      "Standup",
      "2026-12-01T16:05:00Z",
      plaudWithMeetingTag,
      meta,
    );
    expect(matches).toHaveLength(0);
  });
});
