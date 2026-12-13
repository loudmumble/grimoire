import type { Note } from "@/store";
import type { NoteMeta } from "@/lib/noteMeta";

export type HealthLevel = "stub" | "orphan" | "decent" | "healthy";

export interface NoteHealth {
  score: number;    // 0–100
  level: HealthLevel;
}

function countLinks(content: string): number {
  return [...content.matchAll(/\[\[[^\]]+\]\]/g)].length;
}

/**
 * `meta` comes from the vault metadata scan. Without it the note's own
 * content is used, which is "" for lazily loaded notes (every note scored as
 * an orphan — P1-1), so callers should always pass it.
 */
export function computeNoteHealth(note: Note, meta?: NoteMeta): NoteHealth {
  let score = 0;

  // Word count contributes up to 40 pts (300+ words = max)
  const wordCount = meta?.wordCount ?? note.wordCount;
  score += Math.min(40, Math.floor((wordCount / 300) * 40));

  // Outgoing links contribute up to 30 pts (5+ links = max)
  const links = meta ? meta.links.length : countLinks(note.content);
  score += Math.min(30, links * 6);

  // Tags contribute up to 20 pts (4+ tags = max)
  const tagCount = meta ? meta.tags.length : note.tags.length;
  score += Math.min(20, tagCount * 5);

  // Recency: edited within 7 days = 10 pts, 30 days = 5 pts, older = 0
  const daysSince = (Date.now() - note.updatedAt) / (1000 * 60 * 60 * 24);
  if (daysSince < 7) score += 10;
  else if (daysSince < 30) score += 5;

  score = Math.min(100, score);

  let level: HealthLevel;
  if (score < 15) level = "stub";
  else if (links === 0) level = "orphan";
  else if (score < 55) level = "decent";
  else level = "healthy";

  return { score, level };
}

export const HEALTH_COLORS: Record<HealthLevel, string> = {
  stub: "var(--red)",
  orphan: "var(--yellow)",
  decent: "var(--blue)",
  healthy: "var(--green)",
};

export const HEALTH_LABELS: Record<HealthLevel, string> = {
  stub: "Stub — needs more content",
  orphan: "Orphan — no outgoing links",
  decent: "Decent — could use more links or tags",
  healthy: "Healthy",
};
