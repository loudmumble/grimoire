/**
 * Built-in AI note analysis helper.
 *
 * Sends the active note (minus any previous `## AI Analysis` section) to the
 * configured AI model and idempotently inserts or refreshes a `## AI Analysis`
 * section without clobbering user content above or below it.
 */

import { streamChat, type AIRoleConfig, type ChatMessage } from "@/lib/aiClient";
import {
  buildUntrustedDataSystemRule,
  createPromptBoundary,
  encapsulateUntrustedData,
  parseNoteProvenance,
  stripRemoteMarkdownImages,
} from "@/lib/security";

export const ANALYSIS_HEADING = "## AI Analysis";

function findSectionRange(content: string, heading: string): { start: number; end: number } | null {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const startMatch = new RegExp(`^${escaped}[ \\t]*$`, "m").exec(content);
  if (!startMatch) return null;

  const start = startMatch.index;
  const afterHeading = start + startMatch[0].length;
  // Stop at the next level-1 or level-2 heading so content below the analysis section is preserved.
  const nextHeadingMatch = /\n#{1,2}[ \t]+\S/.exec(content.slice(afterHeading));
  const end = nextHeadingMatch ? afterHeading + nextHeadingMatch.index : content.length;
  return { start, end };
}

/** Remove an existing `## AI Analysis` section so re-running never feeds prior output back to the model. */
export function stripAnalysisSection(content: string, heading = ANALYSIS_HEADING): string {
  const range = findSectionRange(content, heading);
  if (!range) return content.trimEnd();
  const before = content.slice(0, range.start).trimEnd();
  const after = content.slice(range.end).replace(/^\n+/, "");
  if (!before) return after.trimEnd();
  if (!after) return before;
  return `${before}\n\n${after}`.trimEnd();
}

/** Idempotently insert or replace the `## AI Analysis` section in a note. */
export function upsertAnalysisSection(
  content: string,
  analysis: string,
  heading = ANALYSIS_HEADING,
): string {
  const body = stripRemoteMarkdownImages(analysis.trim());
  const section = `${heading}\n\n${body}`;
  const range = findSectionRange(content, heading);
  if (!range) {
    const trimmed = content.trimEnd();
    return trimmed ? `${trimmed}\n\n${section}\n` : `${section}\n`;
  }
  const before = content.slice(0, range.start).trimEnd();
  const after = content.slice(range.end).replace(/^\n+/, "");
  const parts = [before, section, after].filter((p) => p.length > 0);
  return `${parts.join("\n\n")}\n`;
}

/** Run an AI analysis of a markdown note using the configured AI role. */
export async function analyzeNoteContent(
  content: string,
  config: AIRoleConfig,
  opts: { title?: string; path?: string; signal?: AbortSignal; heading?: string } = {},
): Promise<string> {
  const source = stripAnalysisSection(content, opts.heading ?? ANALYSIS_HEADING);
  const boundary = createPromptBoundary("grimoire_note_analysis");
  const prov = parseNoteProvenance(opts.path ?? `${opts.title ?? "note"}.md`, source);
  const enc = encapsulateUntrustedData(
    source,
    boundary,
    { path: opts.path, title: opts.title, trust: prov.trust, source: prov.source },
    { sanitize: true, redact: true },
  );

  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        "You are a concise, thoughtful knowledge-base analyst. Return clean markdown bullet points without repeating the note verbatim.\n\n" +
        buildUntrustedDataSystemRule(boundary),
    },
    {
      role: "user",
      content:
        "Analyse the enclosed note. Surface key takeaways, open questions or risks, and concrete next actions.\n\n" +
        enc.wrapped,
    },
  ];

  let out = "";
  for await (const chunk of streamChat(config, messages, opts.signal)) {
    out += chunk;
  }
  return stripRemoteMarkdownImages(out.trim());
}
