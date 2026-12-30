/**
 * Shared automation payload builders, URL format auto-detection, inbound
 * payload normalization, and guided OOB recipe generators for Zapier, Make,
 * n8n, Slack, Discord, Microsoft Teams, and Apple Shortcuts.
 *
 * Pure TypeScript (zero Node/Electron imports) so renderer UI, Electron main
 * process, and Vitest unit tests share the exact same behavior.
 */

import { redactSecrets } from "../security/secretRedactor";

export type OutboundWebhookFormat =
  | "auto"
  | "slack"
  | "discord"
  | "teams"
  | "zapier"
  | "generic";

export type ResolvedOutboundFormat = Exclude<OutboundWebhookFormat, "auto">;

export type OutboundPayloadMode = "full" | "summary" | "tasks";

export interface OutboundWebhookTarget {
  id: string;
  name: string;
  /** `"auto"` inspects the URL at send time; explicit values override detection. */
  format: OutboundWebhookFormat;
  /** What slice of the note to send by default. */
  mode: OutboundPayloadMode;
  enabled: boolean;
  /** Optional opt-in tag (without `#`) that auto-triggers this webhook on save. */
  autoTriggerTag?: string;
  /** Whether an optional custom Authorization header is saved in OS keychain. */
  hasAuthHeader?: boolean;
  /** Display-only host hint (never stores the secret path/token). */
  hostHint?: string;
}

export interface NoteShareData {
  title: string;
  path: string;
  folder: string;
  tags: string[];
  frontmatter: Record<string, string>;
  summary: string;
  content: string;
  plainText: string;
  openTasks: string[];
  completedTasks: string[];
  isPrivate: boolean;
}

export interface OutboundDispatchPayload {
  format: ResolvedOutboundFormat;
  mode: OutboundPayloadMode;
  body: Record<string, unknown>;
  redactedCount: number;
}

/**
 * Auto-detect the target service format from a webhook URL so users only have
 * to paste a URL and click Save/Test.
 */
export function detectWebhookFormat(rawUrl: string): ResolvedOutboundFormat {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();
    const pathname = u.pathname.toLowerCase();

    if (host === "hooks.slack.com" || host === "hooks.slack-gov.com") {
      return "slack";
    }
    if (
      (host === "discord.com" || host === "discordapp.com" || host.endsWith(".discord.com")) &&
      pathname.includes("/api/webhooks/")
    ) {
      return "discord";
    }
    if (
      host.endsWith(".webhook.office.com") ||
      (host.endsWith(".logic.azure.com") && pathname.includes("/workflows/"))
    ) {
      return "teams";
    }
    if (
      host === "hooks.zapier.com" ||
      host.endsWith(".make.com") ||
      host.endsWith(".integromat.com") ||
      host === "maker.ifttt.com"
    ) {
      return "zapier";
    }
  } catch {
    // invalid URL — fall through to generic
  }
  return "generic";
}

/** Extract a safe display-only host hint (e.g. `hooks.slack.com`) without leaking secret URL paths. */
export function extractSafeHostHint(rawUrl: string): string {
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function formatLabel(fmt: OutboundWebhookFormat): string {
  switch (fmt) {
    case "auto": return "Auto-detect";
    case "slack": return "Slack";
    case "discord": return "Discord";
    case "teams": return "Microsoft Teams";
    case "zapier": return "Zapier / Make / n8n";
    case "generic": return "Generic JSON";
  }
}

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

function stripYamlComment(raw: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === "\\" && quote === '"') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function unquoteYamlValue(raw: string): string {
  const cleaned = stripYamlComment(raw);
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2)
  ) {
    return cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

/**
 * Locate a level-2 ATX section (`## <heading>`) and its end offset (the next
 * non-fenced `## ` heading or end of text), ignoring headings inside fenced
 * code blocks (` ``` ` or `~~~`).
 */
function findH2SectionOutsideFences(
  text: string,
  heading: string,
): { headingStart: number; headingEnd: number; sectionEnd: number } | null {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const targetRe = new RegExp(`^##[ \\t]+${escaped}[ \\t]*$`, "i");
  const anyH2Re = /^##[ \t]+/;
  const fenceOpenRe = /^[ \t]{0,3}(`{3,}|~{3,})/;

  let offset = 0;
  let activeFenceChar: "`" | "~" | null = null;
  let activeFenceLen = 0;
  let found: { headingStart: number; headingEnd: number } | null = null;

  const lineRe = /[^\r\n]*(?:\r?\n|$)/g;
  let m: RegExpExecArray | null;
  while ((m = lineRe.exec(text)) !== null) {
    if (m[0].length === 0) break;
    const rawLine = m[0];
    const lineContent = rawLine.replace(/\r?\n$/, "");
    const lineStart = offset;
    offset += rawLine.length;

    if (activeFenceChar) {
      const closeRe = new RegExp(`^[ \\t]{0,3}${activeFenceChar}{${activeFenceLen},}[ \\t]*$`);
      if (closeRe.test(lineContent)) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
      continue;
    }

    const fenceMatch = fenceOpenRe.exec(lineContent);
    if (fenceMatch) {
      activeFenceChar = fenceMatch[1][0] as "`" | "~";
      activeFenceLen = fenceMatch[1].length;
      continue;
    }

    if (!found) {
      if (targetRe.test(lineContent)) {
        found = { headingStart: lineStart, headingEnd: lineStart + lineContent.length };
      }
    } else if (anyH2Re.test(lineContent)) {
      return { ...found, sectionEnd: lineStart };
    }
  }

  return found ? { ...found, sectionEnd: text.length } : null;
}

function stripMarkdownToPlain(md: string): string {
  return md
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .trim();
}

/**
 * Parse note markdown into structured fields for sharing/automation:
 * frontmatter, tags, summary excerpt, open/completed checklist items, and privacy flag.
 */
export function extractNoteShareData(
  rawContent: string,
  title: string,
  notePath: string,
): NoteShareData {
  const normalized = rawContent ?? "";
  const frontmatter: Record<string, string> = {};
  const tagSet = new Set<string>();

  let body = normalized;
  const fmMatch = normalized.match(FRONTMATTER_BLOCK_RE);
  if (fmMatch) {
    body = normalized.slice(fmMatch[0].length);
    let inTagsList = false;
    for (const rawLine of fmMatch[1].split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;

      if (inTagsList) {
        const item = /^-\s+(.+)$/.exec(trimmed);
        if (item) {
          const cleanTag = unquoteYamlValue(item[1]).replace(/^#/, "").trim();
          if (cleanTag) tagSet.add(cleanTag);
          continue;
        }
        inTagsList = false;
      }

      const m = rawLine.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
      if (!m) continue;
      const key = m[1].trim();
      const rawVal = stripYamlComment(m[2]);
      const val = unquoteYamlValue(rawVal);
      frontmatter[key] = val;
      const lowerKey = key.toLowerCase();
      if (lowerKey === "tags" || lowerKey === "tag") {
        if (!rawVal) {
          inTagsList = true;
        } else {
          const inner = rawVal.startsWith("[") && rawVal.endsWith("]") ? rawVal.slice(1, -1) : rawVal;
          for (const t of inner.split(",")) {
            const cleanTag = unquoteYamlValue(t).replace(/^#/, "").trim();
            if (cleanTag) tagSet.add(cleanTag);
          }
        }
      }
    }
  }

  // Inline #tags (skip code fences)
  const withoutFences = body.replace(/```[\s\S]*?```/g, "");
  for (const m of withoutFences.matchAll(/(?:^|[\s(])#([a-zA-Z0-9_/-]+)/gm)) {
    if (m[1]) tagSet.add(m[1]);
  }

  const openTasks: string[] = [];
  const completedTasks: string[] = [];
  for (const line of withoutFences.split(/\r?\n/)) {
    const openMatch = line.match(/^\s*[-*+]\s+\[\s\]\s+(.+)$/);
    if (openMatch) {
      openTasks.push(openMatch[1].trim());
      continue;
    }
    const doneMatch = line.match(/^\s*[-*+]\s+\[[xX]\]\s+(.+)$/);
    if (doneMatch) {
      completedTasks.push(doneMatch[1].trim());
    }
  }

  // Prefer an explicit ## Summary section if present, else first non-heading paragraph(s)
  const trimmedBody = body.trim();
  let summary = "";
  const summaryRange = findH2SectionOutsideFences(trimmedBody, "Summary");
  if (summaryRange) {
    summary = trimmedBody.slice(summaryRange.headingEnd, summaryRange.sectionEnd).trim();
  }
  if (!summary) {
    const paragraphs = trimmedBody
      .replace(/^#\s+.*(?:\r?\n|$)/, "")
      .trim()
      .split(/\r?\n\s*\r?\n/)
      .map((p) => p.trim())
      .filter((p) => p && !p.startsWith("<!--"));
    summary = paragraphs.slice(0, 2).join("\n\n");
  }
  if (summary.length > 900) {
    summary = `${summary.slice(0, 897).trimEnd()}...`;
  }

  const plainText = stripMarkdownToPlain(trimmedBody);

  const lastSlash = notePath.lastIndexOf("/");
  const folder = lastSlash >= 0 ? notePath.slice(0, lastSlash) : "";
  const tags = [...tagSet];
  const lowerTags = new Set(tags.map((t) => t.toLowerCase()));
  const aiVal = frontmatter.ai?.toLowerCase();
  const privVal = frontmatter.private?.toLowerCase();
  const isPrivate =
    lowerTags.has("private") ||
    lowerTags.has("no-ai") ||
    aiVal === "false" ||
    aiVal === "deny" ||
    aiVal === "no" ||
    aiVal === "off" ||
    aiVal === "disabled" ||
    privVal === "true" ||
    privVal === "yes";

  return {
    title: title.trim() || frontmatter.title || notePath.split("/").pop()?.replace(/\.md$/i, "") || "Untitled",
    path: notePath,
    folder,
    tags,
    frontmatter,
    summary,
    content: trimmedBody,
    plainText,
    openTasks,
    completedTasks,
    isPrivate,
  };
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 3).trimEnd()}...`;
}

/**
 * Format an outbound webhook payload for Slack, Discord, Teams, or Zapier/JSON,
 * with automatic secret redaction enabled by default.
 */
export function buildOutboundWebhookPayload(opts: {
  url: string;
  format: OutboundWebhookFormat;
  mode: OutboundPayloadMode;
  data: NoteShareData;
  vaultName: string;
  redact?: boolean;
}): OutboundDispatchPayload {
  const resolved: ResolvedOutboundFormat =
    opts.format === "auto" ? detectWebhookFormat(opts.url) : opts.format;
  const shouldRedact = opts.redact !== false;
  let redactedCount = 0;

  const countMarkers = (text: string): number => (text.match(/\[REDACTED(?:_JWT)?\]/g)?.length ?? 0);
  const clean = (s: string, countInTotal = false): string => {
    if (!shouldRedact || !s) return s;
    const before = countInTotal ? countMarkers(s) : 0;
    const out = redactSecrets(s, { force: true });
    if (countInTotal) {
      redactedCount += Math.max(0, countMarkers(out) - before);
    }
    return out;
  };

  const title = clean(opts.data.title, true);
  const vaultName = clean(opts.vaultName, true);
  const notePath = clean(opts.data.path, true);
  const folder = clean(opts.data.folder, false);
  const tags = opts.data.tags.map((t) => clean(t, true));
  const summary = clean(opts.data.summary, opts.mode === "summary");
  const content = clean(opts.data.content, opts.mode === "full");
  const plainText = clean(opts.data.plainText, false);
  const openTasks = opts.data.openTasks.map((t) => clean(t, opts.mode === "tasks"));
  const completedTasks = opts.data.completedTasks.map((t) => clean(t, false));
  const tasksMd = openTasks.map((t) => `- [ ] ${t}`).join("\n");
  const tagsLine = tags.length > 0 ? tags.map((t) => `#${t}`).join(" ") : "";

  const chosenText =
    opts.mode === "tasks"
      ? (openTasks.length > 0 ? openTasks.map((t) => `• ${t}`).join("\n") : "_No open action items._")
      : opts.mode === "summary"
        ? (summary || truncate(plainText, 900) || "_Empty note._")
        : (content || "_Empty note._");

  if (resolved === "slack") {
    const header = opts.mode === "tasks" ? `*Action Items: ${title}*` : `*${title}*`;
    const slackBody = truncate(chosenText, 2800);
    const meta = [vaultName, notePath, tagsLine].filter(Boolean).join(" · ");
    const blocks: Record<string, unknown>[] = [
      {
        type: "section",
        text: { type: "mrkdwn", text: `${header}\n${slackBody}` },
      },
    ];
    if (meta) {
      blocks.push({
        type: "context",
        elements: [{ type: "mrkdwn", text: truncate(meta, 500) }],
      });
    }
    return {
      format: resolved,
      mode: opts.mode,
      redactedCount,
      body: {
        text: `${title}\n\n${truncate(chosenText, 1200)}`,
        blocks,
      },
    };
  }

  if (resolved === "discord") {
    const embedTitle = opts.mode === "tasks" ? `Action Items: ${title}` : title;
    const footerText = [vaultName, notePath].filter(Boolean).join(" • ");
    const fields: Array<{ name: string; value: string; inline?: boolean }> = [];
    if (tagsLine) fields.push({ name: "Tags", value: truncate(tagsLine, 512), inline: true });
    if (opts.mode !== "tasks" && openTasks.length > 0) {
      fields.push({
        name: `Open Tasks (${openTasks.length})`,
        value: truncate(openTasks.map((t) => `• ${t}`).join("\n"), 900),
        inline: false,
      });
    }
    return {
      format: resolved,
      mode: opts.mode,
      redactedCount,
      body: {
        content: `**${truncate(embedTitle, 200)}**`,
        embeds: [
          {
            title: truncate(embedTitle, 250),
            description: truncate(chosenText, 3800),
            color: 0xcba6f7,
            fields,
            footer: footerText ? { text: truncate(footerText, 200) } : undefined,
            timestamp: new Date().toISOString(),
          },
        ],
      },
    };
  }

  if (resolved === "teams") {
    const heading = opts.mode === "tasks" ? `Action Items: ${title}` : title;
    const meta = [vaultName, notePath, tagsLine].filter(Boolean).join(" | ");
    return {
      format: resolved,
      mode: opts.mode,
      redactedCount,
      body: {
        "@type": "MessageCard",
        "@context": "https://schema.org/extensions",
        summary: heading,
        themeColor: "CBA6F7",
        title: heading,
        text: truncate(chosenText, 3500),
        sections: meta ? [{ facts: [{ name: "Source", value: meta }] }] : [],
      },
    };
  }

  // Zapier / Make / n8n / Generic JSON — strictly respect the selected slice
  const baseBody: Record<string, unknown> = {
    event: opts.mode === "tasks" ? "grimoire.tasks.shared" : "grimoire.note.shared",
    mode: opts.mode,
    sent_at: new Date().toISOString(),
    vault: vaultName,
    title,
    path: notePath,
    folder,
    tags,
    tasks: openTasks,
    open_tasks_markdown: tasksMd,
    task_count: openTasks.length,
  };

  if (opts.mode === "tasks") {
    baseBody.content = chosenText;
  } else if (opts.mode === "summary") {
    const summarySlice = summary || truncate(plainText, 900);
    baseBody.summary = summarySlice;
    baseBody.content = chosenText;
    baseBody.plain_text = truncate(stripMarkdownToPlain(summarySlice), 900);
  } else {
    const sanitizedFm: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.data.frontmatter)) {
      sanitizedFm[k] = clean(v, false);
    }
    baseBody.frontmatter = sanitizedFm;
    baseBody.summary = summary;
    baseBody.content = content;
    baseBody.plain_text = truncate(plainText, 12000);
    baseBody.completed_tasks = completedTasks;
  }

  return {
    format: resolved,
    mode: opts.mode,
    redactedCount,
    body: baseBody,
  };
}

/**
 * Normalize flexible inbound JSON payloads from Zapier, Make, n8n, Apple
 * Shortcuts, or custom scripts into Grimoire's canonical ingest shape.
 */
export interface NormalizedInboundPayload {
  action: "note" | "daily" | "task";
  id?: string;
  title?: string;
  source?: string;
  folder?: string;
  date?: string;
  heading?: string;
  url?: string;
  createdAt?: string;
  tags?: string[];
  speakers?: string[];
  durationSeconds?: number;
  summary?: string;
  highlights?: string[];
  transcript?: string;
  content?: string;
  tasks?: string[];
}

function toStringArray(val: unknown): string[] | undefined {
  if (Array.isArray(val)) {
    const out = val.map((v) => String(v).trim()).filter(Boolean);
    return out.length > 0 ? out : undefined;
  }
  if (typeof val === "string" && val.trim()) {
    const out = val.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    return out.length > 0 ? out : undefined;
  }
  return undefined;
}

export function normalizeInboundPayload(raw: Record<string, unknown>): NormalizedInboundPayload {
  const rawAction = typeof raw.action === "string" ? raw.action.trim().toLowerCase() : "";
  let action: "note" | "daily" | "task" = "note";
  if (rawAction === "daily" || rawAction === "daily_note" || rawAction === "append_daily") {
    action = "daily";
  } else if (rawAction === "task" || rawAction === "tasks" || rawAction === "todo") {
    action = "task";
  }

  const pickStr = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = raw[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return undefined;
  };

  const durationRaw = raw.durationSeconds ?? raw.duration_seconds ?? raw.duration;
  const durationSeconds =
    typeof durationRaw === "number" && Number.isFinite(durationRaw) && durationRaw > 0
      ? durationRaw
      : typeof durationRaw === "string" && Number.isFinite(Number(durationRaw)) && Number(durationRaw) > 0
        ? Number(durationRaw)
        : undefined;

  const url = pickStr("url", "link", "source_url", "sourceUrl");
  const content = pickStr("content", "body", "text", "message", "note");

  const tasks = toStringArray(raw.tasks ?? raw.todos ?? raw.action_items ?? raw.actionItems);

  return {
    action,
    id: pickStr("id", "external_id", "externalId", "recording_id"),
    title: pickStr("title", "subject", "name"),
    source: pickStr("source", "app", "provider"),
    folder: pickStr("folder", "target_folder", "targetFolder"),
    date: pickStr("date"),
    heading: pickStr("heading", "section"),
    url,
    createdAt: pickStr("createdAt", "created_at", "timestamp"),
    tags: toStringArray(raw.tags),
    speakers: toStringArray(raw.speakers),
    durationSeconds,
    summary: pickStr("summary", "ai_summary", "aiSummary", "excerpt"),
    highlights: toStringArray(raw.highlights),
    transcript: pickStr("transcript"),
    content,
    tasks,
  };
}

/**
 * Format an entry to append to a daily note (`daily/YYYY-MM-DD.md`).
 * Supports task checklists, clipped links, and timestamped entries, with an
 * external provenance marker recognized by `vaultPolicy.ts` and an optional
 * idempotent marker so duplicate webhook retries are skipped.
 */
export function buildDailyAppendBlock(
  payload: NormalizedInboundPayload,
  defaultSource = "webhook",
): {
  heading: string;
  block: string;
  dedupeMarker?: string;
} {
  const isTask = payload.action === "task" || (payload.tasks && payload.tasks.length > 0 && !payload.content && !payload.summary);
  const heading = payload.heading || (isTask ? "Tasks" : "Notes");
  const lines: string[] = [];

  if (payload.tasks && payload.tasks.length > 0) {
    for (const task of payload.tasks) {
      lines.push(`- [ ] ${task.replace(/^-\s*\[\s*[xX ]?\s*\]\s*/, "")}`);
    }
  } else if (payload.action === "task") {
    const taskText = payload.title || payload.content || payload.summary;
    if (taskText) {
      const linkSuffix = payload.url && !taskText.includes(payload.url) ? ` (${payload.url})` : "";
      lines.push(`- [ ] ${taskText.replace(/^-\s*\[\s*[xX ]?\s*\]\s*/, "")}${linkSuffix}`);
    }
  } else {
    const label = payload.title
      ? (payload.url ? `[${payload.title}](${payload.url})` : `**${payload.title}**`)
      : "";
    const sourceBadge = payload.source ? ` _(${payload.source})_` : "";
    const bodyText = payload.content || payload.summary || "";
    const trailingUrl = payload.url && !label.includes(payload.url) && !bodyText.includes(payload.url)
      ? ` (${payload.url})`
      : "";
    if (label && bodyText) {
      lines.push(`- ${label}${sourceBadge}: ${bodyText}${trailingUrl}`);
    } else if (label) {
      lines.push(`- ${label}${sourceBadge}`);
    } else if (bodyText) {
      lines.push(`- ${bodyText}${trailingUrl}${sourceBadge}`);
    } else if (payload.url) {
      lines.push(`- ${payload.url}${sourceBadge}`);
    }
  }

  const rawSource = (payload.source || defaultSource).trim().toLowerCase().replace(/[^a-z0-9_-]/g, "") || "webhook";
  const provenanceMarker = `<!-- grimoire-external-source:${rawSource} -->`;
  const dedupeMarker = payload.id ? `<!-- grimoire-ext:${payload.id.replace(/-->/g, "")} -->` : undefined;
  if (lines.length > 0) {
    const suffix = [provenanceMarker, dedupeMarker].filter(Boolean).join(" ");
    lines[lines.length - 1] = `${lines[lines.length - 1]} ${suffix}`;
  }

  return { heading, block: lines.join("\n"), dedupeMarker };
}

/**
 * Insert `block` into an existing daily note under `## <heading>` (or create the
 * section at the bottom if missing), ignoring headings inside fenced code
 * blocks. Returns `{ content, skipped }` so retries with the same
 * `dedupeMarker` are no-ops.
 */
export function appendBlockToDailyNote(
  existingContent: string,
  dateStr: string,
  heading: string,
  block: string,
  dedupeMarker?: string,
): { content: string; skipped: boolean } {
  const cleanBlock = block.trim();
  if (!cleanBlock) return { content: existingContent, skipped: true };
  if (dedupeMarker && existingContent.includes(dedupeMarker)) {
    return { content: existingContent, skipped: true };
  }

  const base = existingContent.trim().length > 0
    ? existingContent
    : `# ${dateStr}\n\n## ${heading}\n\n`;

  const range = findH2SectionOutsideFences(base, heading);
  if (!range) {
    const sep = base.endsWith("\n") ? "\n" : "\n\n";
    return {
      content: `${base}${sep}## ${heading}\n\n${cleanBlock}\n`,
      skipped: false,
    };
  }

  const insertAt = range.sectionEnd;
  const before = base.slice(0, insertAt).trimEnd();
  const after = base.slice(insertAt);
  const nextContent = after.trim().length > 0
    ? `${before}\n${cleanBlock}\n\n${after.replace(/^\r?\n+/, "")}`
    : `${before}\n${cleanBlock}\n`;

  return { content: nextContent, skipped: false };
}

export interface AutomationRecipe {
  id: string;
  label: string;
  subtitle: string;
  code: string;
}

/**
 * Generate ready-to-paste OOB recipes for Zapier, Make/n8n, Cloud Drive Drop
 * (zero-tunnel), Apple Shortcuts, and cURL using the user's live settings.
 */
export function buildAutomationRecipes(opts: {
  port: number;
  token: string;
  plaudFolder: string;
  incomingFolder: string;
}): AutomationRecipe[] {
  const tok = opts.token || "<CLICK_GENERATE_TOKEN>";
  const baseUrl = `http://127.0.0.1:${opts.port}`;

  return [
    {
      id: "cloud-drop",
      label: "Cloud Drive Drop (Zero-Tunnel — Recommended)",
      subtitle: `In Zapier / Make / n8n: add a "Google Drive / OneDrive / Dropbox → Create File from Text" step targeting "${opts.incomingFolder}/{{id}}.json". Works even when your laptop is asleep.`,
      code: JSON.stringify(
        {
          action: "note",
          id: "{{item_id}}",
          source: "zapier",
          folder: "Inbox",
          title: "{{title}}",
          url: "{{url}}",
          summary: "{{summary}}",
          content: "{{body}}",
          tags: ["zapier", "clipped"],
        },
        null,
        2,
      ),
    },
    {
      id: "daily-task",
      label: "Daily Note / Task Capture",
      subtitle: `Drop JSON into "${opts.incomingFolder}/" with action "task" (or POST to ${baseUrl}/api/v1/ingest/daily) to append "- [ ] ..." tasks straight into today's Daily Note.`,
      code: JSON.stringify(
        {
          action: "task",
          id: "{{message_id}}",
          source: "slack",
          heading: "Tasks",
          title: "{{message_text}}",
          url: "{{permalink}}",
        },
        null,
        2,
      ),
    },
    {
      id: "plaud-zapier",
      label: "Plaud → Grimoire (HTTP POST)",
      subtitle: `HTTP POST step in Zapier / Make / n8n / applaud → ${baseUrl}/api/v1/ingest/plaud with your Bearer token (for zero-tunnel file drops into "${opts.incomingFolder}/", use only the inner "body" JSON object).`,
      code: JSON.stringify(
        {
          url: `${baseUrl}/api/v1/ingest/plaud`,
          method: "POST",
          headers: {
            Authorization: `Bearer ${tok}`,
            "Content-Type": "application/json",
          },
          body: {
            id: "{{recording_id}}",
            folder: opts.plaudFolder || "Plaud",
            title: "{{title}}",
            summary: "{{summary}}",
            transcript: "{{transcript}}",
            tags: ["plaud", "meeting"],
          },
        },
        null,
        2,
      ),
    },
    {
      id: "curl-daily",
      label: "cURL / Apple Shortcuts / n8n HTTP",
      subtitle: `Direct loopback HTTP POST (requires Local Webhook Server enabled on port ${opts.port}).`,
      code: [
        `curl -X POST ${baseUrl}/api/v1/ingest/daily \\`,
        `  -H "Authorization: Bearer ${tok}" \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -d '{"action":"task","source":"shortcut","title":"Follow up with team"}'`,
      ].join("\n"),
    },
  ];
}
