/**
 * Cross-connector Meeting-to-Plaud / Audio Transcript Auto-Linker.
 *
 * Matches a calendar meeting (by timestamp window ±45 minutes or title overlap)
 * to ingested Plaud / audio-inbox transcript notes in the vault and inserts
 * idempotent `[[wikilink]]` references.
 */

import type { Note } from "@/store";
import type { NoteMeta } from "@/lib/noteMeta";

const RECORDING_SOURCES = new Set(["plaud", "audio-inbox"]);

export interface MeetingMatchCandidate {
  noteId: string;
  title: string;
  path: string;
  reason: "time-window" | "title-match";
  deltaMinutes?: number;
}

function tokenizeTitle(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  );
}

/**
 * Find Plaud / audio-inbox notes that correspond to a calendar meeting.
 */
export function findMatchingRecordingsForMeeting(
  meetingTitle: string,
  meetingStartIso: string,
  notes: Note[],
  noteMeta: Map<string, NoteMeta>,
  windowMinutes = 45,
): MeetingMatchCandidate[] {
  const meetingMs = new Date(meetingStartIso).getTime();
  const meetingTokens = tokenizeTitle(meetingTitle);
  const matches: MeetingMatchCandidate[] = [];

  for (const note of notes) {
    const meta = noteMeta.get(note.id);
    const source = meta?.frontmatter?.source?.toLowerCase() ?? "";
    const isRecording =
      RECORDING_SOURCES.has(source) ||
      note.path.toLowerCase().startsWith("plaud/");
    if (!isRecording) continue;

    // 1. Time-window match (within ±windowMinutes of meeting start)
    const createdStr = meta?.frontmatter?.created;
    const noteMs = createdStr ? new Date(createdStr).getTime() : note.createdAt;
    if (!Number.isNaN(meetingMs) && !Number.isNaN(noteMs)) {
      const deltaMinutes = Math.abs(noteMs - meetingMs) / 60_000;
      if (deltaMinutes <= windowMinutes) {
        matches.push({
          noteId: note.id,
          title: note.title,
          path: note.path,
          reason: "time-window",
          deltaMinutes: Math.round(deltaMinutes),
        });
        continue;
      }
    }

    // 2. Strong title token overlap (>= 2 shared meaningful words)
    if (meetingTokens.size >= 2) {
      const recTokens = tokenizeTitle(note.title);
      let shared = 0;
      for (const t of meetingTokens) {
        if (recTokens.has(t)) shared++;
      }
      if (shared >= 2) {
        matches.push({
          noteId: note.id,
          title: note.title,
          path: note.path,
          reason: "title-match",
        });
      }
    }
  }

  return matches;
}

/**
 * Append a `## Related Recordings` section with `[[wikilink]]` entries to a
 * meeting note without duplicating any links already present.
 */
export function appendRecordingLinksToMeeting(
  meetingMarkdown: string,
  candidates: MeetingMatchCandidate[],
): string {
  const toAdd = candidates.filter((c) => {
    const barePath = c.path.replace(/\.md$/i, "");
    return (
      !meetingMarkdown.includes(`[[${barePath}]]`) &&
      !meetingMarkdown.includes(`[[${barePath}|`) &&
      !meetingMarkdown.includes(`[[${c.title}]]`)
    );
  });
  if (toAdd.length === 0) return meetingMarkdown;

  const lines = toAdd.map((c) => {
    const barePath = c.path.replace(/\.md$/i, "");
    const label = c.deltaMinutes !== undefined ? ` *(recorded ±${c.deltaMinutes}m)*` : "";
    return `- [[${barePath}|${c.title}]]${label}`;
  });

  if (meetingMarkdown.includes("## Related Recordings")) {
    return meetingMarkdown.replace(
      "## Related Recordings",
      `## Related Recordings\n${lines.join("\n")}`,
    );
  }

  return `${meetingMarkdown.trimEnd()}\n\n## Related Recordings\n\n${lines.join("\n")}\n`;
}

/**
 * Reverse direction: given a newly ingested Plaud / Audio recording note,
 * find existing calendar/meeting notes in the vault that match by timestamp
 * window (±windowMinutes) or title overlap (>= 2 shared meaningful words).
 */
export function findMatchingMeetingsForRecording(
  recordingTitle: string,
  recordingCreatedIso: string,
  notes: Note[],
  noteMeta: Map<string, NoteMeta>,
  windowMinutes = 45,
  excludePath?: string,
): MeetingMatchCandidate[] {
  const recMs = new Date(recordingCreatedIso).getTime();
  const recTokens = tokenizeTitle(recordingTitle);
  const matches: MeetingMatchCandidate[] = [];
  const normExclude = excludePath?.replace(/\\/g, "/").toLowerCase();

  for (const note of notes) {
    const normPath = note.path.replace(/\\/g, "/").toLowerCase();
    if (normExclude && normPath === normExclude) continue;

    const meta = noteMeta.get(note.id);
    const source = meta?.frontmatter?.source?.toLowerCase() ?? "";
    // Never treat a recording note (even if tagged #meeting) as a meeting target
    const isRecording = RECORDING_SOURCES.has(source) || normPath.startsWith("plaud/");
    if (isRecording) continue;

    const isMeeting =
      source === "calendar" ||
      normPath.startsWith("meetings/") ||
      (Array.isArray(meta?.tags) && meta.tags.some((t) => t.toLowerCase() === "meeting"));
    if (!isMeeting) continue;

    const createdStr = meta?.frontmatter?.created;
    const noteMs = createdStr ? new Date(createdStr).getTime() : note.createdAt;
    if (!Number.isNaN(recMs) && !Number.isNaN(noteMs)) {
      const deltaMinutes = Math.abs(recMs - noteMs) / 60_000;
      if (deltaMinutes <= windowMinutes) {
        matches.push({
          noteId: note.id,
          title: note.title,
          path: note.path,
          reason: "time-window",
          deltaMinutes: Math.round(deltaMinutes),
        });
        continue;
      }
    }

    if (recTokens.size >= 2) {
      const meetingTokens = tokenizeTitle(note.title);
      let shared = 0;
      for (const t of recTokens) {
        if (meetingTokens.has(t)) shared++;
      }
      if (shared >= 2) {
        matches.push({
          noteId: note.id,
          title: note.title,
          path: note.path,
          reason: "title-match",
        });
      }
    }
  }

  return matches;
}
