/**
 * Vault consolidation: group related notes (by tag) and have the agent model
 * synthesise each group into one overview note under `consolidated/`.
 *
 * Each overview links back to its sources with [[wikilinks]], so the graph and
 * backlinks panels show where every point came from. Source notes are never
 * modified. Re-running overwrites the previous overview for the same tag.
 * The `consolidated/` folder is skipped by the semantic index (ai.ts /
 * mobileEmbeddings.ts) and by grouping here, so overviews never feed into
 * later overviews.
 */
import type { AIRoleConfig, ChatMessage } from "@/lib/aiClient";
import { streamChat } from "@/lib/aiClient";
import {
  buildUntrustedDataSystemRule,
  createPromptBoundary,
  encapsulateUntrustedData,
  evaluateNoteAccess,
  parseNoteProvenance,
  stripRemoteMarkdownImages,
} from "@/lib/security";

export const CONSOLIDATED_FOLDER = "consolidated";

export interface ConsolidationSource {
  id: string;
  path: string;
  title: string;
  tags: string[];
}

export interface ConsolidationGroup {
  tag: string;
  notes: ConsolidationSource[];
}

export interface GroupOptions {
  /** Ignore tags with fewer notes than this (default 2). */
  minNotes?: number;
  /** Cap notes per group, largest groups first (default 25). */
  maxNotesPerGroup?: number;
  /** Cap the number of groups (default 20). */
  maxGroups?: number;
  /** Only consolidate these tags (case-insensitive). */
  onlyTags?: string[];
}

/** Group notes by tag. Pure; no I/O. */
export function groupNotesForConsolidation(
  notes: ConsolidationSource[],
  opts: GroupOptions = {},
): ConsolidationGroup[] {
  const minNotes = opts.minNotes ?? 2;
  const maxPer = opts.maxNotesPerGroup ?? 25;
  const maxGroups = opts.maxGroups ?? 20;
  const only = opts.onlyTags?.map((t) => t.toLowerCase().replace(/^#/, ""));
  const byTag = new Map<string, { tag: string; notes: ConsolidationSource[] }>();
  for (const n of notes) {
    if (n.path.toLowerCase().startsWith(CONSOLIDATED_FOLDER + "/")) continue;
    if (!n.path.toLowerCase().endsWith(".md")) continue;
    const lowerTags = n.tags.map((t) => t.replace(/^#/, "").trim().toLowerCase());
    if (lowerTags.includes("no-ai") || lowerTags.includes("private")) continue;
    for (const raw of n.tags) {
      const tag = raw.replace(/^#/, "").trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (only && !only.includes(key)) continue;
      const g = byTag.get(key) ?? { tag, notes: [] };
      if (!g.notes.some((x) => x.id === n.id)) g.notes.push(n);
      byTag.set(key, g);
    }
  }
  return [...byTag.values()]
    .filter((g) => g.notes.length >= minNotes)
    .sort((a, b) => b.notes.length - a.notes.length || a.tag.localeCompare(b.tag))
    .slice(0, maxGroups)
    .map((g) => ({ tag: g.tag, notes: g.notes.slice(0, maxPer) }));
}

/** File name for a tag's overview: nested tags become folders. */
export function overviewPathFor(tag: string): string {
  const safe = tag
    .split("/")
    .map((seg) => seg.replace(/[\\:*?"<>|]/g, "-").replace(/^\.+/, "").trim() || "tag")
    .join("/");
  return `${CONSOLIDATED_FOLDER}/${safe}.md`;
}

const PER_NOTE_CHARS = 4000;
const PER_GROUP_CHARS = 60000;

export function buildConsolidationPrompt(
  tag: string,
  sources: { title: string; content: string; path?: string }[],
): ChatMessage[] {
  const boundary = createPromptBoundary("grimoire_consolidation_note");
  let budget = PER_GROUP_CHARS;
  const parts: string[] = [];
  for (const s of sources) {
    if (budget <= 0) break;
    const cap = Math.min(PER_NOTE_CHARS, budget);
    const prov = parseNoteProvenance(s.path ?? `${s.title}.md`, s.content);
    const enc = encapsulateUntrustedData(
      s.content,
      boundary,
      { path: s.path, title: s.title, trust: prov.trust, source: prov.source },
      { sanitize: true, redact: true, maxChars: cap },
    );
    budget -= enc.sanitizedText.length;
    parts.push(enc.wrapped);
  }
  const safeTag = tag.replace(/[\r\n]+/g, " ").trim();
  return [
    {
      role: "system",
      content:
        "You consolidate a person's notes. Write ONE Markdown overview that merges what the notes say: " +
        "group related points, remove duplication, keep concrete facts, and flag contradictions. " +
        "Cite the note each point comes from as a wikilink, e.g. [[Note title]], using only the titles given. " +
        "Use these sections: ## Summary, ## Key points, ## Open questions. " +
        "Do not invent facts that are not in the notes. Output only the Markdown body, no front matter.\n\n" +
        buildUntrustedDataSystemRule(boundary),
    },
    {
      role: "user",
      content: `Topic tag: #${safeTag}\n\n${parts.join("\n\n")}`,
    },
  ];
}

export function renderOverview(tag: string, body: string, sourceTitles: string[], now = new Date()): string {
  const date = now.toISOString().slice(0, 10);
  const safeBody = stripRemoteMarkdownImages(body.trim());
  const fm = [
    "---",
    `title: "${tag.replace(/"/g, "'")} — overview"`,
    `source: ai-consolidated`,
    `tags: [consolidated]`,
    `consolidated_from: ${JSON.stringify(sourceTitles)}`,
    `generated: ${date}`,
    "---",
  ].join("\n");
  const sources = sourceTitles.map((t) => `- [[${t}]]`).join("\n");
  return `${fm}\n\n# #${tag} — overview\n\n${safeBody}\n\n## Sources\n\n${sources}\n`;
}

export interface ConsolidateDeps {
  agent: AIRoleConfig;
  readContent: (note: ConsolidationSource) => Promise<string>;
  writeFile: (relativePath: string, content: string) => Promise<void>;
  onProgress?: (done: number, total: number, tag: string) => void;
  signal?: AbortSignal;
  /** Injectable for tests. */
  complete?: (agent: AIRoleConfig, messages: ChatMessage[], signal?: AbortSignal) => Promise<string>;
}

async function defaultComplete(agent: AIRoleConfig, messages: ChatMessage[], signal?: AbortSignal): Promise<string> {
  let out = "";
  for await (const chunk of streamChat(agent, messages, signal)) out += chunk;
  return out;
}

export interface ConsolidateResult {
  written: string[];
  failed: { tag: string; error: string }[];
}

export async function consolidateGroups(groups: ConsolidationGroup[], deps: ConsolidateDeps): Promise<ConsolidateResult> {
  const complete = deps.complete ?? defaultComplete;
  const result: ConsolidateResult = { written: [], failed: [] };
  for (let i = 0; i < groups.length; i++) {
    if (deps.signal?.aborted) break;
    const g = groups[i];
    deps.onProgress?.(i, groups.length, g.tag);
    try {
      const sources: { title: string; content: string; path: string }[] = [];
      for (const n of g.notes) {
        try {
          const content = await deps.readContent(n);
          const access = evaluateNoteAccess(n.path, content, { includeExternalIngested: true });
          if (!access.allowed) continue;
          sources.push({ title: n.title, content, path: n.path });
        } catch { /* skip unreadable */ }
      }
      if (sources.length === 0) throw new Error("no readable notes");
      const body = await complete(deps.agent, buildConsolidationPrompt(g.tag, sources), deps.signal);
      if (!body.trim()) throw new Error("model returned no text");
      const rel = overviewPathFor(g.tag);
      await deps.writeFile(rel, renderOverview(g.tag, body, sources.map((s) => s.title)));
      result.written.push(rel);
    } catch (e) {
      if (deps.signal?.aborted) break;
      result.failed.push({ tag: g.tag, error: e instanceof Error ? e.message : String(e) });
    }
  }
  deps.onProgress?.(groups.length, groups.length, "");
  return result;
}
