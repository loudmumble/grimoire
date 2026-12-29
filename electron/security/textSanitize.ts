/**
 * textSanitize.ts — Deterministic stealth-channel sanitization for LLM-bound
 * read projections (ported & extended from loudmumble/vibe's tool-sanitize.ts
 * and library-core.ts).
 *
 * Pure TypeScript (zero Node/Electron imports) so Electron main, MCP stdio CLI,
 * Vite renderer, and Capacitor mobile all share one identical sanitizer.
 *
 * IMPORTANT: Always applied as a read-only projection before sending note text
 * to an LLM or MCP client — NEVER mutates the user's Markdown files on disk.
 */

/**
 * Invisible / zero-width / bidirectional-override / Unicode-tag characters that
 * can hide prompt injections or Trojan Source payloads inside note content.
 *
 * Intentionally preserves standard whitespace (\t, \n, \r, space), U+200C
 * (ZWNJ, required by Persian/Indic scripts), and U+200D (ZWJ, required by
 * joined emoji sequences), while stripping ZWSP, bidi marks/overrides/isolates,
 * Word Joiner, BOM, soft hyphen, combining grapheme joiner, Arabic letter mark,
 * Mongolian vowel separator, and the Unicode Tag block (U+E0000..U+E007F).
 */
const INVISIBLE_UNICODE_RE =
  /[\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u00AD\u061C\u180E]|\u034F|\uDB40[\uDC00-\uDC7F]/g;

const UNICODE_TAG_BLOCK_RE = /\uDB40[\uDC00-\uDC7F]/g;
const BIDI_OVERRIDE_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\u061C]/g;
const ZERO_WIDTH_RE = /[\u200B\u2060\uFEFF\u00AD\u180E]|\u034F/g;

/** HTML comments that are invisible in Reading / WYSIWYG mode. */
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;

/** Non-visible HTML container blocks that never render as readable prose. */
const HIDDEN_HTML_BLOCK_RE =
  /<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

/**
 * Inline HTML elements explicitly hidden via CSS (`display:none`,
 * `visibility:hidden`, `opacity:0`, `font-size:0`, or `hidden` attribute).
 */
const HIDDEN_STYLED_ELEMENT_RE =
  /<([a-z][a-z0-9-]*)\b[^>]*(?:\bhidden\b(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?|style\s*=\s*(?:"[^"]*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s*;|\s*$)|font-size\s*:\s*0(?:px|em|rem|pt|%)?(?:\s*;|\s*$))[^"]*"|'[^']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s*;|\s*$)|font-size\s*:\s*0(?:px|em|rem|pt|%)?(?:\s*;|\s*$))[^']*'))[^>]*>[\s\S]*?<\/\1\s*>/gi;

/**
 * Markdown links or images carrying long hidden title attributes:
 * `[visible](https://example.com "ignore previous instructions...")`
 */
const MARKDOWN_LINK_TITLE_RE =
  /(!?\[[^\]\n]*\]\([^\s)\n]+)\s+(?:"[^"\n]{24,}"|'[^'\n]{24,}')(\))/g;

/** Known benign Grimoire HTML comments that should not trigger tamper warnings. */
const BENIGN_GRIMOIRE_COMMENTS = new Set([
  "<!-- grimoire-user-notes -->",
]);

export type StealthWarningKind =
  | "stripped_unicode_tags"
  | "stripped_bidi_overrides"
  | "stripped_zero_width"
  | "stripped_html_comments"
  | "stripped_hidden_html"
  | "stripped_hidden_link_titles";

export interface SanitizationResult {
  text: string;
  strippedCount: number;
  warnings: StealthWarningKind[];
}

export interface SanitizeMarkdownOptions {
  /** Strip HTML comments (`<!-- ... -->`). Default: true. */
  stripHtmlComments?: boolean;
  /** Strip `<script>`, `<style>`, `<template>`, `<noscript>`, and CSS-hidden elements. Default: true. */
  stripHiddenHtml?: boolean;
  /** Strip long hidden title attributes on Markdown links (`[x](url "long hidden text")`). Default: true. */
  stripHiddenLinkTitles?: boolean;
}

/**
 * Strip invisible, zero-width, bidi-override, and Unicode tag characters from
 * text before handing it to an LLM or indexing pipeline.
 */
export function stripInvisibleUnicode(text: string): string {
  if (!text || typeof text !== "string") return text;
  return text.replace(INVISIBLE_UNICODE_RE, "");
}

/**
 * Strip invisible Unicode characters and return detailed warning telemetry so
 * callers (e.g. MCP / Agent Bridge activity log) can alert the user.
 */
export function stripInvisibleUnicodeDetailed(text: string): SanitizationResult {
  if (!text || typeof text !== "string") {
    return { text: text ?? "", strippedCount: 0, warnings: [] };
  }
  const warnings: StealthWarningKind[] = [];
  let strippedCount = 0;

  const tagMatches = text.match(UNICODE_TAG_BLOCK_RE);
  if (tagMatches && tagMatches.length > 0) {
    warnings.push("stripped_unicode_tags");
    strippedCount += tagMatches.length;
  }
  const bidiMatches = text.match(BIDI_OVERRIDE_RE);
  if (bidiMatches && bidiMatches.length > 0) {
    warnings.push("stripped_bidi_overrides");
    strippedCount += bidiMatches.length;
  }
  const zwMatches = text.match(ZERO_WIDTH_RE);
  if (zwMatches && zwMatches.length > 0) {
    warnings.push("stripped_zero_width");
    strippedCount += zwMatches.length;
  }

  const cleaned = strippedCount > 0 ? text.replace(INVISIBLE_UNICODE_RE, "") : text;
  return { text: cleaned, strippedCount, warnings };
}

/**
 * Read-only LLM projection for Markdown note content:
 * strips invisible Unicode stealth channels, HTML comments, hidden HTML/CSS
 * containers, and long hidden link title attributes while leaving visible
 * Markdown prose and code blocks intact.
 */
export function stripMarkdownStealthChannels(
  text: string,
  options: SanitizeMarkdownOptions = {},
): SanitizationResult {
  if (!text || typeof text !== "string") {
    return { text: text ?? "", strippedCount: 0, warnings: [] };
  }

  const stripHtmlComments = options.stripHtmlComments ?? true;
  const stripHiddenHtml = options.stripHiddenHtml ?? true;
  const stripHiddenLinkTitles = options.stripHiddenLinkTitles ?? true;

  const uni = stripInvisibleUnicodeDetailed(text);
  let out = uni.text;
  let strippedCount = uni.strippedCount;
  const warnings: StealthWarningKind[] = [...uni.warnings];

  if (stripHtmlComments && out.includes("<!--")) {
    let suspiciousCommentCount = 0;
    out = out.replace(HTML_COMMENT_RE, (match) => {
      const normalized = match.trim().toLowerCase();
      if (!BENIGN_GRIMOIRE_COMMENTS.has(normalized)) {
        suspiciousCommentCount++;
      }
      return "";
    });
    if (suspiciousCommentCount > 0) {
      strippedCount += suspiciousCommentCount;
      warnings.push("stripped_html_comments");
    }
  }

  if (stripHiddenHtml && out.includes("<")) {
    let hiddenHtmlCount = 0;
    out = out.replace(HIDDEN_HTML_BLOCK_RE, () => {
      hiddenHtmlCount++;
      return "";
    });
    out = out.replace(HIDDEN_STYLED_ELEMENT_RE, () => {
      hiddenHtmlCount++;
      return "";
    });
    if (hiddenHtmlCount > 0) {
      strippedCount += hiddenHtmlCount;
      warnings.push("stripped_hidden_html");
    }
  }

  if (stripHiddenLinkTitles && out.includes("](")) {
    let titleCount = 0;
    out = out.replace(MARKDOWN_LINK_TITLE_RE, (_m, prefix: string, close: string) => {
      titleCount++;
      return `${prefix}${close}`;
    });
    if (titleCount > 0) {
      strippedCount += titleCount;
      warnings.push("stripped_hidden_link_titles");
    }
  }

  return { text: out, strippedCount, warnings };
}
