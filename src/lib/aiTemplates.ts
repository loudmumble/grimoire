import type { ChatMessage } from "@/lib/aiClient";
import {
  buildUntrustedDataSystemRule,
  createPromptBoundary,
  encapsulateUntrustedData,
  parseNoteProvenance,
} from "@/lib/security";

export interface TemplateContext {
  selection?: string;
  title?: string;
  content?: string;
  filename?: string;
}

export function processTemplate(template: string, context: TemplateContext): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;

  const values: Record<string, string | undefined> = {
    selection: context.selection,
    title: context.title,
    content: context.content,
    filename: context.filename,
    date,
    time,
    datetime: `${date} ${time}`,
  };

  return template.replace(
    /\{\{(selection|title|content|filename|date|time|datetime)\}\}/g,
    (match, key: string) => (values[key] !== undefined ? values[key]! : match),
  );
}

/**
 * Render an AI template into strictly separated `[system, user]` chat messages
 * where `{{selection}}` and `{{content}}` are sanitized, secret-redacted, and
 * wrapped in per-call randomized nonce XML tags.
 */
export function buildGuardedTemplateMessages(
  template: string,
  context: TemplateContext,
  extraSystemInstruction?: string,
): ChatMessage[] {
  const boundary = createPromptBoundary("grimoire_note_selection");
  const prov = parseNoteProvenance(
    context.filename ?? `${context.title ?? "note"}.md`,
    context.content ?? context.selection ?? "",
  );

  const guardedContext: TemplateContext = {
    ...context,
    selection:
      context.selection !== undefined
        ? encapsulateUntrustedData(
            context.selection,
            boundary,
            { title: context.title, path: context.filename, trust: prov.trust, source: prov.source, kind: "selection" },
            { sanitize: true, redact: true },
          ).wrapped
        : undefined,
    content:
      context.content !== undefined
        ? encapsulateUntrustedData(
            context.content,
            boundary,
            { title: context.title, path: context.filename, trust: prov.trust, source: prov.source, kind: "note" },
            { sanitize: true, redact: true },
          ).wrapped
        : undefined,
  };

  const rendered = processTemplate(template, guardedContext);
  const usesInlineVar =
    template.includes("{{selection}}") || template.includes("{{content}}");
  const userContent =
    usesInlineVar || !guardedContext.selection
      ? rendered
      : `${rendered}\n\n${guardedContext.selection}`;

  const systemParts = [
    extraSystemInstruction?.trim() ||
      "You are a concise Markdown writing assistant. Perform the user's requested edit or transformation on the enclosed note text and return only the requested output.",
    buildUntrustedDataSystemRule(boundary),
  ];

  return [
    { role: "system", content: systemParts.join("\n\n") },
    { role: "user", content: userContent },
  ];
}

export const TEMPLATE_VARIABLES = [
  { name: "{{selection}}", description: "Selected text (floating toolbar)" },
  { name: "{{title}}", description: "Current note title" },
  { name: "{{content}}", description: "Current note content" },
  { name: "{{filename}}", description: "Current note filename" },
  { name: "{{date}}", description: "Current date (YYYY-MM-DD)" },
  { name: "{{time}}", description: "Current time (HH:MM)" },
  { name: "{{datetime}}", description: "Current date and time" },
];
