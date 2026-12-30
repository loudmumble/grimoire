/**
 * vaultPolicy.ts — Deterministic provenance classification and AI/MCP vault
 * access scoping for Grimoire.
 *
 * Pure TypeScript (zero Node/Electron imports).
 *
 * Enforces non-invertible policies:
 *  - Internal `.grimoire/` and `.trash/` are ALWAYS denied.
 *  - Notes marked with frontmatter `ai: false` / `ai: deny` or tags `#no-ai` /
 *    `#private` (configurable) are denied for AI indexing, consolidation, and MCP.
 *  - Externally ingested notes (`source:` frontmatter from Mail/Plaud/Webhook/
 *    Audio/Calendar connectors, or residing under external-ingest folders) are
 *    classified as `trust: "external-ingested"` and excluded from MCP by default
 *    unless explicitly opted in (`includeExternalIngested: true`).
 *  - When MCP writes are enabled, writes default to a staging sandbox folder
 *    (`Agent-Drafts/` + `daily/`) unless unrestricted writes are explicitly enabled.
 */

export type NoteTrustTier = "local-authored" | "external-ingested" | "ai-generated";

export interface NoteProvenance {
  trust: NoteTrustTier;
  source: string;
  tags: string[];
  aiDisabledByFrontmatter: boolean;
}

export interface VaultAiPolicy {
  /**
   * Optional folder allowlist (vault-relative prefixes, e.g. `["Projects", "Notes"]`).
   * Empty / undefined means all non-excluded folders are permitted.
   */
  allowedFolders?: string[];
  /**
   * Vault-relative folder prefixes always excluded from AI/MCP access.
   * Defaults to `[".grimoire", ".trash"]`.
   */
  excludedFolders?: string[];
  /**
   * Tags (without leading `#`, case-insensitive) that exclude a note from AI/MCP.
   * Defaults to `["no-ai", "private"]`.
   */
  deniedTags?: string[];
  /**
   * Whether externally ingested notes (connector `source:` frontmatter or
   * residing in `Mail/`, `Plaud/`, `Inbox/`) may be exposed.
   * Defaults to `false` for MCP/Agent Bridge, `true` for interactive local chat.
   */
  includeExternalIngested?: boolean;
  /**
   * External connector folder prefixes treated as `external-ingested` even if
   * frontmatter was manually stripped. Defaults to `["Mail", "Plaud", "Inbox", "inbox"]`.
   */
  externalIngestFolders?: string[];
  /**
   * When MCP write access is enabled, restrict `write_note` and `append_to_note`
   * to this folder (plus `daily/` for `create_daily_note`).
   * Defaults to `"Agent-Drafts"`. Pass `null` or `""` for unrestricted vault writes.
   */
  writeSandboxFolder?: string | null;
}

export const DEFAULT_WRITE_SANDBOX_FOLDER = "Agent-Drafts";

export const DEFAULT_EXTERNAL_INGEST_FOLDERS: readonly string[] = [
  "Mail",
  "Plaud",
  "Inbox",
  "inbox",
];

export const DEFAULT_DENIED_TAGS: readonly string[] = ["no-ai", "private"];

const ALWAYS_EXCLUDED_PREFIXES = [".grimoire", ".trash", ".git", ".obsidian", "node_modules"];

const EXTERNAL_SOURCES = new Set([
  "imap",
  "mail",
  "email",
  "gmail",
  "proton",
  "plaud",
  "webhook",
  "zapier",
  "audio-inbox",
  "calendar",
  "ics",
  "rss",
  "web-clipper",
]);

const AI_GENERATED_SOURCES = new Set([
  "ai-consolidated",
  "consolidated",
  "ai-summary",
]);

function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

function normalizeFolderPrefix(folder: string): string {
  return normalizeRelPath(folder).toLowerCase();
}

function pathMatchesFolder(relPath: string, folderPrefix: string): boolean {
  const normPath = normalizeRelPath(relPath).toLowerCase();
  const normFolder = normalizeFolderPrefix(folderPrefix);
  if (!normFolder) return false;
  return normPath === normFolder || normPath.startsWith(`${normFolder}/`);
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Lightweight, zero-dependency YAML frontmatter + inline `#tag` parser for
 * provenance and policy checks.
 */
export function parseNoteProvenance(relPath: string, content: string, policy?: VaultAiPolicy): NoteProvenance {
  const normPath = normalizeRelPath(relPath);
  const tags = new Set<string>();
  let source = "";
  let aiDisabledByFrontmatter = false;

  // 1. Parse YAML frontmatter block if present at start of file
  let body = content;
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (fmMatch) {
    const fm = fmMatch[1];
    body = content.slice(fmMatch[0].length);
    const lines = fm.split(/\r?\n/);
    let inTagsList = false;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;

      if (inTagsList) {
        const item = /^-\s+(.+)$/.exec(line);
        if (item) {
          const t = unquoteYamlScalar(item[1]).replace(/^#/, "").trim().toLowerCase();
          if (t) tags.add(t);
          continue;
        }
        inTagsList = false;
      }

      const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      const val = kv[2].trim();

      if (key === "source" && val) {
        source = unquoteYamlScalar(val).toLowerCase();
      } else if (key === "ai" && val) {
        const lower = unquoteYamlScalar(val).toLowerCase();
        if (lower === "false" || lower === "deny" || lower === "no" || lower === "off" || lower === "disabled") {
          aiDisabledByFrontmatter = true;
        }
      } else if (key === "tags" || key === "tag") {
        if (!val) {
          inTagsList = true;
        } else if (val.startsWith("[") && val.endsWith("]")) {
          for (const part of val.slice(1, -1).split(",")) {
            const t = unquoteYamlScalar(part).replace(/^#/, "").trim().toLowerCase();
            if (t) tags.add(t);
          }
        } else {
          for (const part of val.split(/[,\s]+/)) {
            const t = unquoteYamlScalar(part).replace(/^#/, "").trim().toLowerCase();
            if (t) tags.add(t);
          }
        }
      }
    }
  }

  // 2. Scan inline #tags and external-append provenance markers outside fenced code blocks
  const strippedCode = body.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
  const INLINE_TAG_RE = /(?:^|[\s([{-])#([A-Za-z][A-Za-z0-9_/-]{0,63})/g;
  let m: RegExpExecArray | null;
  while ((m = INLINE_TAG_RE.exec(strippedCode)) !== null) {
    tags.add(m[1].toLowerCase());
  }
  const externalMarkerMatch = /<!--\s*grimoire-external-source:([A-Za-z0-9_-]+)\s*-->/i.exec(strippedCode);
  const hasExternalMarker = Boolean(externalMarkerMatch);

  // 3. Determine trust tier from path + frontmatter source + external-append markers
  const externalFolders = policy?.externalIngestFolders ?? DEFAULT_EXTERNAL_INGEST_FOLDERS;
  const inConsolidated =
    pathMatchesFolder(normPath, "consolidated") || normPath.toLowerCase().includes("/consolidated/");
  const inExternalFolder = externalFolders.some((f) => pathMatchesFolder(normPath, f));

  let trust: NoteTrustTier = "local-authored";
  if (hasExternalMarker) {
    trust = "external-ingested";
    const markerSrc = externalMarkerMatch![1].toLowerCase();
    const normalizedMarker = markerSrc === "local" || markerSrc === "user" ? "external" : markerSrc;
    if (!source || source === "local" || source === "user" || AI_GENERATED_SOURCES.has(source)) {
      source = normalizedMarker;
    }
  } else if (AI_GENERATED_SOURCES.has(source) || inConsolidated || tags.has("consolidated")) {
    trust = "ai-generated";
    if (!source) source = "ai-consolidated";
  } else if (
    (source && source !== "local" && source !== "user") ||
    inExternalFolder ||
    EXTERNAL_SOURCES.has(source)
  ) {
    trust = "external-ingested";
    if (!source) {
      const top = normPath.split("/")[0]?.toLowerCase() || "external";
      source = top;
    }
  } else if (!source) {
    source = "local";
  }

  return {
    trust,
    source,
    tags: [...tags],
    aiDisabledByFrontmatter,
  };
}

export interface PolicyDecision {
  allowed: boolean;
  reason?: string;
  provenance: NoteProvenance;
}

/**
 * Evaluate whether a note path (and optional content) is allowed under `policy`.
 * Pass `content` whenever available so frontmatter (`ai: false`, `source:`)
 * and inline `#no-ai` tags are enforced deterministically.
 */
export function evaluateNoteAccess(
  relPath: string,
  content: string | undefined,
  policy: VaultAiPolicy = {},
): PolicyDecision {
  const normPath = normalizeRelPath(relPath);
  const provenance = parseNoteProvenance(normPath, content ?? "", policy);

  // 1. Hard-blocked internal paths (non-invertible)
  const segments = normPath.toLowerCase().split("/");
  for (const blocked of ALWAYS_EXCLUDED_PREFIXES) {
    if (segments.includes(blocked)) {
      return {
        allowed: false,
        reason: `Access to internal directory "${blocked}" is forbidden`,
        provenance,
      };
    }
  }

  // 2. Explicit excludedFolders
  const excluded = policy.excludedFolders ?? [];
  for (const folder of excluded) {
    if (pathMatchesFolder(normPath, folder)) {
      return {
        allowed: false,
        reason: `Path "${normPath}" is excluded by folder policy ("${folder}")`,
        provenance,
      };
    }
  }

  // 3. Optional folder allowlist
  const allowedFolders = (policy.allowedFolders ?? []).map((f) => f.trim()).filter(Boolean);
  if (allowedFolders.length > 0 && !allowedFolders.some((f) => pathMatchesFolder(normPath, f))) {
    return {
      allowed: false,
      reason: `Path "${normPath}" is outside allowed folders (${allowedFolders.join(", ")})`,
      provenance,
    };
  }

  // 4. Frontmatter `ai: false` / `ai: deny`
  if (provenance.aiDisabledByFrontmatter) {
    return {
      allowed: false,
      reason: `Note "${normPath}" opts out of AI/MCP access via frontmatter (ai: false)`,
      provenance,
    };
  }

  // 5. Denied tags (`#no-ai`, `#private`, etc.)
  const deniedTags = new Set(
    (policy.deniedTags ?? DEFAULT_DENIED_TAGS).map((t) => t.replace(/^#/, "").trim().toLowerCase()).filter(Boolean),
  );
  for (const tag of provenance.tags) {
    if (deniedTags.has(tag)) {
      return {
        allowed: false,
        reason: `Note "${normPath}" is excluded by tag #${tag}`,
        provenance,
      };
    }
  }

  // 6. External-ingested provenance gate (default-deny for MCP unless opted in)
  const includeExternal = policy.includeExternalIngested ?? false;
  if (!includeExternal && provenance.trust === "external-ingested") {
    return {
      allowed: false,
      reason: `Externally ingested note "${normPath}" (source: ${provenance.source}) is excluded by default. Enable 'Include External Connector Notes' to allow access.`,
      provenance,
    };
  }

  return { allowed: true, provenance };
}

/**
 * Evaluate whether an agent write target path is permitted by `writeSandboxFolder`.
 * - When `writeSandboxFolder` is `undefined`, defaults to `Agent-Drafts` (plus `daily/` for daily notes).
 * - When `writeSandboxFolder` is `null` or `""`, full-vault writes are permitted (except internal dirs).
 */
export function evaluateWriteTarget(
  relPath: string,
  policy: VaultAiPolicy = {},
  opts: { allowDailyFolder?: boolean } = {},
): { allowed: boolean; reason?: string } {
  const normPath = normalizeRelPath(relPath);
  const segments = normPath.toLowerCase().split("/");
  for (const blocked of ALWAYS_EXCLUDED_PREFIXES) {
    if (segments.includes(blocked)) {
      return { allowed: false, reason: `Writing to internal directory "${blocked}" is forbidden` };
    }
  }

  const sandboxRaw =
    policy.writeSandboxFolder === undefined
      ? DEFAULT_WRITE_SANDBOX_FOLDER
      : policy.writeSandboxFolder;
  const sandbox = typeof sandboxRaw === "string" ? normalizeRelPath(sandboxRaw) : "";
  if (!sandbox) {
    return { allowed: true };
  }

  if (pathMatchesFolder(normPath, sandbox)) {
    return { allowed: true };
  }
  if (opts.allowDailyFolder && pathMatchesFolder(normPath, "daily")) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason: `Agent writes are sandboxed to "${sandbox}/". Path "${normPath}" is outside the write sandbox (enable unrestricted writes or target "${sandbox}/").`,
  };
}
