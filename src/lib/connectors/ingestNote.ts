/**
 * Shared note ingestion formatter for external connectors (Plaud, Zapier/Webhooks,
 * Local Audio Auto-Pipeline, Email, Calendar, and Agentic tools).
 *
 * Guarantees:
 *   - Safe, sanitized filenames (strips path traversal & OS-illegal chars)
 *   - Deterministic YAML frontmatter with `source` & `external_id`
 *   - Idempotent re-sync preserving user notes below `<!-- grimoire-user-notes -->`
 */

export const USER_NOTES_MARKER = "<!-- grimoire-user-notes -->";

export interface IngestNoteInput {
  source: string;
  externalId: string;
  title: string;
  createdAt?: string;
  folder?: string;
  tags?: string[];
  speakers?: string[];
  durationSeconds?: number;
  summary?: string;
  highlights?: string[];
  transcript?: string;
  body?: string;
  audioEmbedPath?: string;
  extraFrontmatter?: Record<string, string | number | boolean>;
}

/**
 * Sanitize an arbitrary title into a safe single-segment `.md` filename
 * (no path separators, no `..`, no control chars).
 */
export function sanitizeIngestFilename(rawTitle: string, fallback = "untitled"): string {
  const cleaned = rawTitle
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, " ") // eslint-disable-line no-control-regex
    .replace(/\.\.+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 110);
  return cleaned || fallback;
}

/**
 * Sanitize a relative folder path inside the vault (strips leading/trailing
 * slashes and any `..` segments).
 */
export function sanitizeVaultFolder(rawFolder: string | undefined, defaultFolder: string): string {
  const src = (rawFolder ?? "").trim() || defaultFolder;
  const parts = src
    .replace(/\\/g, "/")
    .split("/")
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== "." && p !== "..");
  return parts.join("/") || defaultFolder;
}

function escapeYamlScalar(val: string): string {
  if (/[:#[\]{},&*?|>!'"%@`\n\r]/.test(val) || val.startsWith(" ") || val.endsWith(" ")) {
    return JSON.stringify(val);
  }
  return val;
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

/**
 * Build a complete Markdown document with YAML frontmatter for an ingested item.
 * If `existingContent` is provided and contains `USER_NOTES_MARKER`, everything
 * below that marker is preserved verbatim so re-syncing never clobbers user edits.
 */
export function formatIngestedNote(
  input: IngestNoteInput,
  existingContent?: string,
): { relativePath: string; markdown: string } {
  const folder = sanitizeVaultFolder(input.folder, "Inbox");
  const datePrefix = (input.createdAt ?? new Date().toISOString()).slice(0, 10);
  const safeTitle = sanitizeIngestFilename(input.title, `${input.source}-${datePrefix}`);
  const relativePath = `${folder}/${datePrefix} - ${safeTitle}.md`;

  const tags = Array.from(
    new Set([input.source.toLowerCase(), ...(input.tags ?? [])].map((t) => t.replace(/^#/, "").trim()).filter(Boolean)),
  );

  const fmLines: string[] = [
    "---",
    `title: ${escapeYamlScalar(input.title.trim() || safeTitle)}`,
    `source: ${escapeYamlScalar(input.source)}`,
    `external_id: ${escapeYamlScalar(input.externalId)}`,
    `created: ${escapeYamlScalar(input.createdAt ?? new Date().toISOString())}`,
    `tags: [${tags.map(escapeYamlScalar).join(", ")}]`,
  ];

  if (input.speakers && input.speakers.length > 0) {
    fmLines.push(`speakers: [${input.speakers.map(escapeYamlScalar).join(", ")}]`);
  }
  if (typeof input.durationSeconds === "number" && input.durationSeconds > 0) {
    fmLines.push(`duration: ${escapeYamlScalar(formatDuration(input.durationSeconds))}`);
  }
  if (input.extraFrontmatter) {
    for (const [k, v] of Object.entries(input.extraFrontmatter)) {
      if (!/^[a-zA-Z0-9_-]+$/.test(k)) continue;
      fmLines.push(`${k}: ${typeof v === "string" ? escapeYamlScalar(v) : String(v)}`);
    }
  }
  fmLines.push("---", "");

  const sections: string[] = [`# ${input.title.trim() || safeTitle}`, ""];

  if (input.audioEmbedPath) {
    sections.push(`![[${input.audioEmbedPath}]]`, "");
  }

  if (input.summary?.trim()) {
    sections.push("## Summary", "", input.summary.trim(), "");
  }

  if (input.highlights && input.highlights.length > 0) {
    sections.push("## Highlights", "");
    for (const h of input.highlights) {
      if (h.trim()) sections.push(`- ${h.trim()}`);
    }
    sections.push("");
  }

  if (input.body?.trim()) {
    sections.push(input.body.trim(), "");
  }

  if (input.transcript?.trim()) {
    sections.push("## Transcript", "", input.transcript.trim(), "");
  }

  // Preserve any user-authored notes below USER_NOTES_MARKER on idempotent re-sync
  let userNotesTail = "";
  if (existingContent) {
    const markerIdx = existingContent.indexOf(USER_NOTES_MARKER);
    if (markerIdx !== -1) {
      userNotesTail = existingContent.slice(markerIdx);
    }
  }

  if (userNotesTail) {
    sections.push(userNotesTail.trimEnd(), "");
  } else {
    sections.push(USER_NOTES_MARKER, "", "## Notes", "", "");
  }

  return {
    relativePath,
    markdown: fmLines.join("\n") + sections.join("\n"),
  };
}
