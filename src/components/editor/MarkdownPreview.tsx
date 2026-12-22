import React, { useMemo, useCallback, useEffect, useRef, useState } from "react";
import { marked, type Tokens } from "marked";
import hljs from "@/lib/hljs";
// hljs colors are injected theme-aware via src/lib/hljsTheme.ts (App.tsx)
import { enrichHljs } from "@/lib/enrichHighlight";
import { sanitizeHtml } from "@/lib/sanitize";
import { decodeLinkPath, isVaultFileLink, openVaultFileLink } from "@/lib/vaultLinks";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { applyPostProcessors } from "@/lib/plugins";
import { convertFileSrc, invoke } from "@/lib/bridge";
import QueryBlock from "@/components/query/QueryBlock";
import StructuredQueryBlock from "@/components/query/StructuredQueryBlock";
import { ExcalidrawInlineRenderer } from "@/plugins/excalidraw";
import { createRoot, type Root } from "react-dom/client";
// Lazy loaders for KaTeX (259KB) and Mermaid (533KB) — shared with the
// Edit-mode math/mermaid decorations.
import { getKatex, getLoadedKatex, onKatexLoad, getMermaid } from "@/lib/lazyRender";
import { parseWikilinkTarget, resolveHeadingSection, resolveBlockById } from "@/lib/blockRefs";
import { isHtmlFenceLanguage, createSandboxedHtmlIframe, type SandboxedIframeHandle } from "@/lib/htmlSandbox";
import { isHtmlFile } from "@/lib/fileTypes";
import { toggleNoteTask } from "@/lib/taskToggle";
import { materializeReadingBlankLines } from "@/lib/readingBlankLines";

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

interface MarkdownPreviewProps {
  noteId?: string;
  content: string;
  onWikilinkClick: (noteId: string) => void;
}

// Base marked options — renderer is built per-render with vault context (see buildHtml)
marked.setOptions({ breaks: true, gfm: true });

// ─── Content segment types ────────────────────────────────────────────────────
type Segment =
  | { type: "markdown"; content: string }
  | { type: "query"; lang: string; content: string }
  | { type: "structured-query"; lang: string; content: string };

const STRUCTURED_LANGS = new Set(["table", "list", "tasks", "dataview"]);

/** Split markdown content into alternating markdown / AI query / deterministic structured query segments. */
function segmentContent(raw: string): Segment[] {
  if (!raw.includes("```")) {
    return [{ type: "markdown", content: raw }];
  }
  const segments: Segment[] = [];
  const FENCE_RE = /^```(gq|grimoire-query|ask|table|list|tasks|dataview)\n([\s\S]*?)^```/gm;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = FENCE_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const md = raw.slice(lastIndex, match.index);
      if (md.trim()) segments.push({ type: "markdown", content: md });
    }
    const lang = match[1].toLowerCase();
    segments.push({
      type: STRUCTURED_LANGS.has(lang) ? "structured-query" : "query",
      lang,
      content: match[2].trim(),
    });
    lastIndex = match.index + match[0].length;
  }

  const tail = raw.slice(lastIndex);
  if (tail.trim()) segments.push({ type: "markdown", content: tail });

  return segments.length > 0 ? segments : [{ type: "markdown", content: raw }];
}

/** Render KaTeX math expressions (sync if already loaded, passthrough if not). */
function renderMath(content: string): string {
  const katexModule = getLoadedKatex();
  if (!katexModule) {
    // Trigger lazy load for next render, return content unchanged for now
    if (content.includes("$")) getKatex();
    return content;
  }
  const k = katexModule.default;
  let result = content.replace(/\$\$([\s\S]+?)\$\$/g, (_, math) => {
    try {
      return k.renderToString(math.trim(), { displayMode: true, throwOnError: false });
    } catch (err) {
      console.warn("KaTeX block render failed:", err);
      return `<pre class="katex-error">${math}</pre>`;
    }
  });
  // (?!\d) — skip $5/$10 (currency); real math rarely opens with a bare digit
  result = result.replace(/(?<!\$)\$(?!\$|\d)([^\n$]+?)\$(?!\$)/g, (_, math) => {
    try {
      return k.renderToString(math.trim(), { displayMode: false, throwOnError: false });
    } catch (err) {
      console.warn("KaTeX inline render failed:", err);
      return `<code class="katex-error">${math}</code>`;
    }
  });
  return result;
}

/**
 * Returns true if a src string is an absolute URL (http/https/data/blob).
 * Everything else is treated as a vault-relative path.
 */
function isAbsoluteUrl(src: string): boolean {
  return /^(?:https?|data|blob):/i.test(src);
}

/**
 * Build a marked renderer that resolves vault-relative images/links.
 * Called once per buildHtml invocation so vaultPath is captured in closure.
 */
function makeRenderer(vaultPath: string | null, htmlBlockIds?: Set<string>): InstanceType<typeof marked.Renderer> {
  const renderer = new marked.Renderer();

  // Standard markdown images: ![alt](src) or ![alt](src "title")
  // Grimoire resolves bare filenames against the vault root — same as Obsidian.
  renderer.image = ({ href: rawHref, text }: Tokens.Image): string => {
    const href = rawHref && !isAbsoluteUrl(rawHref) ? decodeLinkPath(rawHref) : rawHref;
    const src = href && !isAbsoluteUrl(href) && vaultPath
      ? convertFileSrc(`${vaultPath}/${href}`)
      : (href ?? "");

    let fallbackAttr = "";
    if (vaultPath && href && !isAbsoluteUrl(href)) {
      const basename = href.split("/").pop() ?? href;
      const defaultFolder = useStore.getState().defaultAttachmentFolder;
      const searchNoteDir = useStore.getState().searchNoteDirForImages;
      const activeNotePath = (useStore.getState().activeTabId ?? useStore.getState().activeNoteId) ?? "";
      const noteFolder = activeNotePath.includes("/") ? activeNotePath.substring(0, activeNotePath.lastIndexOf("/")) : "";
      const fallbacks = [];
      if (defaultFolder) fallbacks.push(convertFileSrc(`${vaultPath}/${defaultFolder}/${basename}`));
      fallbacks.push(convertFileSrc(`${vaultPath}/attachments/${basename}`));
      fallbacks.push(convertFileSrc(`${vaultPath}/Attachments/${basename}`));
      if (searchNoteDir && noteFolder) {
        fallbacks.push(convertFileSrc(`${vaultPath}/${noteFolder}/${basename}`));
        fallbacks.push(convertFileSrc(`${vaultPath}/${noteFolder}/images/${basename}`));
        fallbacks.push(convertFileSrc(`${vaultPath}/${noteFolder}/img/${basename}`));
      }
      fallbackAttr = ` data-fallbacks="${escapeAttr(fallbacks.join(","))}"`;
    }

    return `<img src="${escapeAttr(src)}"${fallbackAttr} alt="${escapeAttr(text)}" class="grimoire-image-embed" loading="lazy" />`;
  };

  const escapeHtml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  renderer.code = ({ text, lang }: Tokens.Code): string => {
    const language = lang || "";
    let highlighted: string;

    if (language === "mermaid") {
      // Don't syntax-highlight mermaid — rendered as a diagram by a separate effect
      highlighted = escapeHtml(text);
    } else if (language && hljs.getLanguage(language)) {
      try {
        highlighted = enrichHljs(hljs.highlight(text, { language }).value);
      } catch {
        highlighted = escapeHtml(text);
      }
    } else {
      // No/unknown language → plain text (Obsidian behavior; auto-detection
      // colored prose in bare fences with random languages)
      highlighted = escapeHtml(text);
    }

    let idAttr = "";
    if (htmlBlockIds && isHtmlFenceLanguage(language)) {
      const id = `html-fence-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      htmlBlockIds.add(id);
      idAttr = ` id="${id}"`;
    }
    const langAttr = language ? ` data-language="${escapeAttr(language)}"` : "";
    return `<pre${idAttr}${langAttr}><code class="hljs${language ? ` language-${escapeAttr(language)}` : ""}">${highlighted}</code></pre>`;
  };

  return renderer;
}

// Bounded LRU cache for rendered HTML so switching tabs back to Reading mode
// is instantaneous without re-running marked + highlight.js.
interface HtmlCacheEntry {
  html: string;
  excalidraw: Array<[string, string]>;
  htmlEmbeds: Array<[string, string]>;
  htmlBlocks: string[];
}
const HTML_CACHE_MAX = 30;
const htmlCache = new Map<string, HtmlCacheEntry>();

function buildHtml(
  content: string,
  vaultPath: string | null,
  excalidrawPlaceholders: Map<string, string>,
  htmlEmbedPlaceholders: Map<string, string>,
  htmlBlockPlaceholders: Set<string>,
): string {
  const katexFlag = getLoadedKatex() ? "1" : "0";
  const cacheKey = `${vaultPath ?? ""}\0${katexFlag}\0${content}`;
  const cached = htmlCache.get(cacheKey);
  if (cached) {
    // Refresh LRU order
    htmlCache.delete(cacheKey);
    htmlCache.set(cacheKey, cached);
    for (const [id, file] of cached.excalidraw) {
      excalidrawPlaceholders.set(id, file);
    }
    for (const [id, file] of cached.htmlEmbeds) {
      htmlEmbedPlaceholders.set(id, file);
    }
    for (const id of cached.htmlBlocks) {
      htmlBlockPlaceholders.add(id);
    }
    return cached.html;
  }

  const localExcalidraw = new Map<string, string>();
  const localHtmlEmbeds = new Map<string, string>();
  const localHtmlBlocks = new Set<string>();

  // Process math BEFORE markdown so code blocks aren't corrupted
  // First, extract fenced code blocks (backtick or tilde fences of 3+ chars,
  // matching closing fence of same char with >= opening length, or EOF)
  // so highlight (==...==) and math substitutions never corrupt code/HTML fences.
  const codeBlocks: string[] = [];
  let processed = content.replace(
    /(^|\n)([ \t]{0,3})(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)(?:\n[ \t]{0,3}\3+[ \t]*(?=\n|$)|$)/g,
    (match, lead: string) => {
      const fenceBlock = lead ? match.slice(lead.length) : match;
      codeBlocks.push(fenceBlock);
      return `${lead}\x00CODE${codeBlocks.length - 1}\x00`;
    },
  );
  // Also protect any single-line ```...``` blocks
  processed = processed.replace(/```[^`\n]+```/g, (match) => {
    codeBlocks.push(match);
    return `\x00CODE${codeBlocks.length - 1}\x00`;
  });
  const inlineCode: string[] = [];
  processed = processed.replace(/`[^`]+`/g, (match) => {
    inlineCode.push(match);
    return `\x00INLINE${inlineCode.length - 1}\x00`;
  });

  // Render math on the non-code content
  processed = renderMath(processed);

  // Show extra blank lines the way Edit mode does (one empty paragraph each).
  processed = materializeReadingBlankLines(processed);

  // Process ==highlight== marks (before restoring code blocks so code content is protected)
  processed = processed.replace(/==([\s\S]*?)==/g, '<mark class="grimoire-highlight">$1</mark>');

  // ─── Excalidraw embeds: process BEFORE general wikilinks ─────────────────
  const EXCALIDRAW_EMBED_RE = /!\[\[([^\]\n|]+?\.excalidraw|(?:\S+\/)?drawing-\d+)(?:\|[^\]]*)?\]\]/gi;
  const EXCALIDRAW_WIKILINK_RE = /(?<!!)\[\[([^\]\n|]+\.excalidraw)(?:\|[^\]]*)?\]\]/gi;

  processed = processed.replace(EXCALIDRAW_EMBED_RE, (_match, filename: string) => {
    const filePath = filename.endsWith(".excalidraw") ? filename : `${filename}.excalidraw`;
    const id = `excalidraw-embed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    excalidrawPlaceholders.set(id, filePath);
    localExcalidraw.set(id, filePath);
    const label = filename.replace(/\.excalidraw$/i, "");
    return `<div class="grimoire-excalidraw-embed-wrap" style="margin:0.8em 0;"><div style="display:flex;align-items:center;justify-content:space-between;padding:4px 8px;background:var(--surface);border:1px solid var(--overlay);border-bottom:none;border-radius:6px 6px 0 0;font-size:11px;color:var(--muted);"><span>✏️ ${escapeAttr(label)}</span><button type="button" data-excalidraw-open="${escapeAttr(filePath)}" style="font-size:11px;padding:1px 8px;border-radius:4px;border:1px solid var(--overlay);background:var(--bg);color:var(--text);cursor:pointer;">Open drawing</button></div><div id="${id}" class="grimoire-excalidraw-embed" data-file="${escapeAttr(filePath)}">Loading drawing ${escapeAttr(filename)}...</div></div>`;
  });

  processed = processed.replace(EXCALIDRAW_WIKILINK_RE, (_match, filename: string) => {
    const id = `excalidraw-embed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    excalidrawPlaceholders.set(id, filename);
    localExcalidraw.set(id, filename);
    const label = filename.replace(/\.excalidraw$/i, "");
    return `<div class="grimoire-excalidraw-embed-wrap" style="margin:0.8em 0;"><div style="display:flex;align-items:center;justify-content:space-between;padding:4px 8px;background:var(--surface);border:1px solid var(--overlay);border-bottom:none;border-radius:6px 6px 0 0;font-size:11px;color:var(--muted);"><span>✏️ ${escapeAttr(label)}</span><button type="button" data-excalidraw-open="${escapeAttr(filename)}" style="font-size:11px;padding:1px 8px;border-radius:4px;border:1px solid var(--overlay);background:var(--bg);color:var(--text);cursor:pointer;">Open drawing</button></div><div id="${id}" class="grimoire-excalidraw-embed" data-file="${escapeAttr(filename)}">Loading drawing ${escapeAttr(label)}...</div></div>`;
  });

  // ─── HTML embeds ![[chart.html]] — process BEFORE generic wikilinks ──────
  const HTML_EMBED_RE = /!\[\[([^\]\n|]+\.html?)(?:\|([^\]]*))?\]\]/gi;
  processed = processed.replace(HTML_EMBED_RE, (_match, rawFilename: string, alias?: string) => {
    const filename = rawFilename.trim();
    const id = `html-embed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    htmlEmbedPlaceholders.set(id, filename);
    localHtmlEmbeds.set(id, filename);
    const label = alias?.trim() || (filename.split("/").pop() ?? filename);
    return `<div class="grimoire-html-embed-wrap" style="margin:0.8em 0;border:1px solid var(--overlay);border-radius:6px;overflow:hidden;"><div style="display:flex;align-items:center;justify-content:space-between;padding:4px 8px;background:var(--surface);border-bottom:1px solid var(--overlay);font-size:11px;color:var(--muted);"><span>🌐 ${escapeAttr(label)}</span><button type="button" data-html-open="${escapeAttr(filename)}" style="font-size:11px;padding:1px 8px;border-radius:4px;border:1px solid var(--overlay);background:var(--bg);color:var(--text);cursor:pointer;">Open HTML</button></div><div id="${id}" class="grimoire-html-embed-host" style="padding:8px;font-size:12px;color:var(--muted);">Loading ${escapeAttr(label)}...</div></div>`;
  });

  // ─── Media embeds ![[file.ext]] — MUST run BEFORE generic [[wikilinks]] ──
  const MEDIA_IMAGE_RE = /!\[\[([^\]\n|]+\.(png|jpe?g|gif|svg|webp|bmp|ico|avif|tiff?))(?:\|[^\]]*)?\]\]/gi;
  const MEDIA_VIDEO_RE = /!\[\[([^\]\n|]+\.(mp4|mkv|avi|mov|webm|flv))(?:\|[^\]]*)?\]\]/gi;
  const MEDIA_AUDIO_RE = /!\[\[([^\]\n|]+\.(mp3|wav|ogg|flac|aac|m4a|wma))(?:\|[^\]]*)?\]\]/gi;
  const MEDIA_PDF_RE   = /!\[\[([^\]\n|]+\.pdf)(?:\|[^\]]*)?\]\]/gi;

  processed = processed.replace(MEDIA_IMAGE_RE, (_match, filename) => {
    const src = vaultPath ? convertFileSrc(`${vaultPath}/${filename}`) : filename;

    let fallbackAttr = "";
    if (vaultPath) {
      const defaultFolder = useStore.getState().defaultAttachmentFolder;
      const searchNoteDir = useStore.getState().searchNoteDirForImages;
      const activeNotePath = (useStore.getState().activeTabId ?? useStore.getState().activeNoteId) ?? "";
      const noteFolder = activeNotePath.includes("/") ? activeNotePath.substring(0, activeNotePath.lastIndexOf("/")) : "";
      const basename = filename.split("/").pop() ?? filename;
      const fallbacks = [];
      if (defaultFolder) fallbacks.push(convertFileSrc(`${vaultPath}/${defaultFolder}/${basename}`));
      fallbacks.push(convertFileSrc(`${vaultPath}/attachments/${basename}`));
      fallbacks.push(convertFileSrc(`${vaultPath}/Attachments/${basename}`));
      if (searchNoteDir && noteFolder) {
        fallbacks.push(convertFileSrc(`${vaultPath}/${noteFolder}/${basename}`));
        fallbacks.push(convertFileSrc(`${vaultPath}/${noteFolder}/images/${basename}`));
        fallbacks.push(convertFileSrc(`${vaultPath}/${noteFolder}/img/${basename}`));
      }
      fallbackAttr = ` data-fallbacks="${escapeAttr(fallbacks.join(","))}"`;
    }

    return `<img src="${escapeAttr(src)}"${fallbackAttr} alt="${escapeAttr(filename)}" class="grimoire-image-embed" loading="lazy" />`;
  });
  processed = processed.replace(MEDIA_VIDEO_RE, (_match, filename) => {
    const src = vaultPath ? convertFileSrc(`${vaultPath}/${filename}`) : filename;
    return `<video controls style="max-width:100%;border-radius:6px;margin:0.8em 0;"><source src="${escapeAttr(src)}" /></video>`;
  });
  processed = processed.replace(MEDIA_AUDIO_RE, (_match, filename) => {
    const src = vaultPath ? convertFileSrc(`${vaultPath}/${filename}`) : filename;
    return `<audio controls style="width:100%;margin:0.6em 0;"><source src="${escapeAttr(src)}" /></audio>`;
  });
  processed = processed.replace(MEDIA_PDF_RE, (_match, filename) => {
    const src = vaultPath ? convertFileSrc(`${vaultPath}/${filename}`) : filename;
    return `<iframe src="${escapeAttr(src)}" style="width:100%;height:600px;border:1px solid var(--overlay);border-radius:6px;margin:0.8em 0;background:var(--surface);"></iframe>`;
  });

  // ─── Note embeds ![[Note]] or ![[Note#Heading]] or ![[Note#^block]] ──────
  processed = processed.replace(/!\[\[([^\]#\n|]+)(?:#([^\]\n|]*))?(?:\|[^\]]*)?\]\]/g, (_m, rawTitle: string, heading?: string) => {
    const title = rawTitle.trim();
    const st = useStore.getState();
    const lower = title.toLowerCase();
    const withMd = lower.endsWith(".md") ? lower : `${lower}.md`;
    const note = st.notes.find(
      (n) => n.title.toLowerCase() === lower || n.path.toLowerCase() === lower || n.path.toLowerCase() === withMd,
    );
    const trimmedSub = heading?.trim();
    const displayTitle = trimmedSub ? `${title} › ${trimmedSub}` : title;
    if (!note) {
      return `<div class="grimoire-note-embed"><div class="grimoire-note-embed-header">📄 ${escapeAttr(displayTitle)}</div><div class="grimoire-note-embed-missing">Note not found</div></div>`;
    }
    const live = st.noteContent.get(note.id) ?? note.content ?? st.noteMeta.get(note.id)?.snippet ?? "";
    let bodyText: string;
    if (trimmedSub?.startsWith("^")) {
      bodyText = resolveBlockById(live, trimmedSub.slice(1))?.text ?? live.replace(/^---[\s\S]*?---\r?\n?/, "").trim();
    } else if (trimmedSub) {
      bodyText = resolveHeadingSection(live, trimmedSub)?.text ?? live.replace(/^---[\s\S]*?---\r?\n?/, "").trim();
    } else {
      bodyText = live.replace(/^---[\s\S]*?---\r?\n?/, "").trim();
    }
    const excerpt = bodyText.slice(0, 400) + (bodyText.length > 400 ? "…" : "");
    const rawTarget = trimmedSub ? `${note.title}#${trimmedSub}` : note.title;
    return `<div class="grimoire-note-embed"><div class="grimoire-note-embed-header">📄 <a href="#" data-wikilink="${escapeAttr(note.title.toLowerCase())}" data-target="${escapeAttr(note.title)}" data-raw-target="${escapeAttr(rawTarget)}" class="grimoire-preview-link grimoire-wikilink">${escapeAttr(displayTitle)}</a></div><div class="grimoire-note-embed-body">${escapeAttr(excerpt)}</div></div>`;
  });

  // ─── Process wikilinks [[Target]] and [[Target|Label]] ───────────────────
  processed = processed.replace(/\[\[([^\]]+)\]\]/g, (_, target) => {
    const parts = target.split("|");
    const fullTarget = parts[0].trim();
    const rawRef = fullTarget.split("#")[0].split("^")[0].trim();
    const label = (parts[1] || fullTarget).trim();
    return `<a href="#" data-wikilink="${escapeAttr(rawRef.toLowerCase())}" data-target="${escapeAttr(rawRef)}" data-raw-target="${escapeAttr(fullTarget)}" class="grimoire-preview-link grimoire-wikilink">${escapeAttr(label)}</a>`;
  });

  // Restore code blocks AFTER all custom syntax processing is done
  // eslint-disable-next-line no-control-regex -- \x00 used as sentinel markers for code block placeholders
  processed = processed.replace(/\x00INLINE(\d+)\x00/g, (_, i) => inlineCode[Number(i)]);
  // eslint-disable-next-line no-control-regex
  processed = processed.replace(/\x00CODE(\d+)\x00/g, (_, i) => codeBlocks[Number(i)]);

  // Use a vault-aware renderer so standard ![alt](filename.jpg) images also resolve correctly
  const renderer = makeRenderer(vaultPath, localHtmlBlocks);
  let html = marked.parse(processed, { async: false, renderer }) as string;
  for (const id of localHtmlBlocks) {
    htmlBlockPlaceholders.add(id);
  }

  // Render callout admonitions (> [!info] Title ...) in Read mode
  html = html.replace(
    /<blockquote>\s*<p>\[!(note|info|warning|warn|error|danger|success|tip|bug|example|quote)\]([^\n<]*)/gi,
    (_m, rawType: string, rest: string) => {
      const t = rawType.toLowerCase();
      const cls = t === "warn" ? "warning" : t === "danger" ? "error" : t;
      const title = rest.trim() || cls.charAt(0).toUpperCase() + cls.slice(1);
      return `<blockquote class="grimoire-callout grimoire-callout-${cls}"><p><strong>${escapeAttr(title)}</strong>`;
    },
  );

  // Make task list checkboxes interactive (both tight <li><input> and loose <li><p><input>)
  let taskIdx = 0;
  html = html.replace(
    /<li>(<p>)?<input (?:checked(?:="")? )?disabled(?:="")? type="checkbox">/g,
    (match, pOpen?: string) => {
      const isChecked = match.includes("checked");
      const idx = taskIdx++;
      return `<li class="task-list-item${isChecked ? " checked" : ""}">${pOpen ?? ""}<input type="checkbox" data-task-index="${idx}"${isChecked ? " checked" : ""}>`;
    }
  );

  // Apply plugin post-processors
  html = applyPostProcessors(html);

  // Store in bounded LRU cache (skip caching notes with live embeds that depend on other notes)
  if (!content.includes("![[")) {
    htmlCache.set(cacheKey, {
      html,
      excalidraw: Array.from(localExcalidraw.entries()),
      htmlEmbeds: Array.from(localHtmlEmbeds.entries()),
      htmlBlocks: Array.from(localHtmlBlocks),
    });
    if (htmlCache.size > HTML_CACHE_MAX) {
      const oldestKey = htmlCache.keys().next().value;
      if (oldestKey !== undefined) htmlCache.delete(oldestKey);
    }
  }

  return html;
}

export default function MarkdownPreview({ noteId, content, onWikilinkClick }: MarkdownPreviewProps) {
  const { notes, vaultPath, theme, readableLineLength } = useStore(useShallow((s) => ({
    notes: s.notes,
    vaultPath: s.vaultPath,
    theme: s.theme,
    readableLineLength: s.readableLineLength,
  })));
  const containerRef = useRef<HTMLDivElement>(null);
  const [katexReady, setKatexReady] = useState(!!getLoadedKatex());
  const excalidrawPlaceholders = useRef<Map<string, string>>(new Map());
  const excalidrawRoots = useRef<Map<string, Root>>(new Map());
  const htmlEmbedPlaceholders = useRef<Map<string, string>>(new Map());
  const htmlBlockPlaceholders = useRef<Set<string>>(new Set());
  // Remember which fenced HTML blocks the user toggled to Source mode so
  // theme / note-list updates do not unexpectedly remount their iframes.
  const sourceModeBlocksRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (getLoadedKatex()) { setKatexReady(true); return; }
    return onKatexLoad(() => setKatexReady(true));
  }, []);

  const segments = useMemo(() => segmentContent(content), [content]);
  const htmlParts = useMemo(() => {
    excalidrawPlaceholders.current.clear();
    htmlEmbedPlaceholders.current.clear();
    htmlBlockPlaceholders.current.clear();
    sourceModeBlocksRef.current.clear();
    let globalTaskIdx = 0;
    return segments.map((seg) => {
      if (seg.type !== "markdown") return null;
      const html = buildHtml(
        seg.content,
        vaultPath,
        excalidrawPlaceholders.current,
        htmlEmbedPlaceholders.current,
        htmlBlockPlaceholders.current,
      );
      // Re-index checkboxes sequentially across all markdown segments so query
      // blocks never reset data-task-index to 0.
      return html.replace(/data-task-index="\d+"/g, () => `data-task-index="${globalTaskIdx++}"`);
    });
  // katexReady is intentionally included: triggers re-render when KaTeX loads asynchronously
  // eslint-disable-next-line react-hooks/exhaustive-deps -- katexReady triggers recompute when KaTeX loads
  }, [segments, vaultPath, katexReady]);

  // Render mermaid diagrams after DOM update
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const mermaidEls = container.querySelectorAll("pre > code.language-mermaid");
    if (mermaidEls.length === 0) return;

    let cancelled = false;
    (async () => {
      const m = await getMermaid(theme);
      for (const el of mermaidEls) {
        if (cancelled) return;
        const pre = el.parentElement;
        if (!pre || pre.dataset.mermaidRendered === "true") continue;
        const code = el.textContent ?? "";
        if (!code.trim()) continue;
        try {
          const id = `mermaid-${Math.random().toString(36).slice(2, 10)}`;
          const { svg } = await m.default.render(id, code.trim());
          pre.dataset.mermaidRendered = "true";
          pre.innerHTML = sanitizeHtml(svg);
          pre.style.background = "transparent";
          pre.style.border = "none";
          pre.style.textAlign = "center";
        } catch (err) {
          console.warn("Mermaid diagram render failed:", err);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [htmlParts, theme]);

  // Click-to-copy for code blocks in reading view
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const pres = container.querySelectorAll<HTMLElement>("pre:not([data-copy-added])");
    const COPY_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
    const CHECK_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 12 9 17 20 6"></polyline></svg>';
    for (const pre of pres) {
      const code = pre.querySelector("code");
      if (!code || code.classList.contains("language-mermaid")) continue;
      pre.dataset.copyAdded = "true";
      const btn = document.createElement("button");
      btn.className = "grimoire-preview-copy";
      btn.title = "Copy code";
      btn.innerHTML = COPY_ICON;
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const text = code.textContent || "";
        try {
          await navigator.clipboard.writeText(text);
          btn.innerHTML = CHECK_ICON;
          setTimeout(() => { btn.innerHTML = COPY_ICON; }, 1500);
        } catch {
          console.warn("MarkdownPreview: clipboard copy failed");
        }
      });
      pre.appendChild(btn);
    }
  }, [htmlParts]);

  // Render Excalidraw drawings into placeholder divs
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const placeholders = excalidrawPlaceholders.current;
    if (placeholders.size === 0) return;

    const roots = new Map<string, Root>();

    for (const [id, filename] of placeholders) {
      const el = container.querySelector(`#${CSS.escape(id)}`);
      if (!el) continue;

      const root = createRoot(el);
      roots.set(id, root);
      root.render(
        React.createElement(ExcalidrawInlineRenderer, { filePath: filename, theme })
      );
    }

    excalidrawRoots.current = roots;

    return () => {
      for (const root of roots.values()) {
        root.unmount();
      }
      excalidrawRoots.current.clear();
    };
  }, [htmlParts, theme]);

  // Hydrate sandboxed ```html code blocks and ![[file.html]] embeds
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    const activeHandles = new Set<SandboxedIframeHandle>();
    const cleanups: Array<() => void> = [];

    const resolveHtmlNote = (filename: string) => {
      const lower = filename.toLowerCase();
      return (
        notes.find((n) => n.path.toLowerCase() === lower) ??
        notes.find((n) => n.path.toLowerCase().endsWith("/" + lower))
      );
    };

    // 1. Fenced ```html / ```html-preview / ```html-render blocks
    // Only hydrate elements with parser-generated IDs so raw author DOM
    // (<pre data-language="html">) cannot forge executable frames.
    for (const blockId of htmlBlockPlaceholders.current) {
      const pre = container.querySelector<HTMLElement>(`pre#${CSS.escape(blockId)}`);
      if (!pre) continue;
      const lang = pre.dataset.language ?? "";
      if (!isHtmlFenceLanguage(lang)) continue;
      if (pre.dataset.htmlRendered === "true") continue;
      const codeEl = pre.querySelector("code");
      const rawCode = codeEl?.textContent ?? "";
      if (!rawCode.trim()) continue;

      pre.dataset.htmlRendered = "true";
      const wrap = document.createElement("div");
      wrap.className = "grimoire-html-block-wrap";
      wrap.style.margin = "0.8em 0";
      wrap.style.border = "1px solid var(--overlay)";
      wrap.style.borderRadius = "6px";
      wrap.style.overflow = "hidden";

      const bar = document.createElement("div");
      bar.style.display = "flex";
      bar.style.alignItems = "center";
      bar.style.justifyContent = "space-between";
      bar.style.padding = "4px 8px";
      bar.style.background = "var(--surface)";
      bar.style.borderBottom = "1px solid var(--overlay)";
      bar.style.fontSize = "11px";
      bar.style.color = "var(--muted)";

      const label = document.createElement("span");
      label.textContent = "🌐 HTML Preview";
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.style.fontSize = "11px";
      toggleBtn.style.padding = "1px 8px";
      toggleBtn.style.borderRadius = "4px";
      toggleBtn.style.border = "1px solid var(--overlay)";
      toggleBtn.style.background = "var(--bg)";
      toggleBtn.style.color = "var(--text)";
      toggleBtn.style.cursor = "pointer";

      bar.appendChild(label);
      bar.appendChild(toggleBtn);

      const previewBox = document.createElement("div");
      let currentHandle: SandboxedIframeHandle | null = null;
      const mountPreview = () => {
        if (currentHandle) return;
        const h = createSandboxedHtmlIframe(rawCode, {
          minHeight: 60,
          maxHeight: 1200,
          title: "Sandboxed HTML block preview",
        });
        currentHandle = h;
        activeHandles.add(h);
        previewBox.innerHTML = "";
        previewBox.appendChild(h.iframe);
      };
      const unmountPreview = () => {
        if (!currentHandle) return;
        currentHandle.destroy();
        activeHandles.delete(currentHandle);
        currentHandle = null;
        previewBox.innerHTML = "";
      };

      const prevDisplay = pre.style.display;
      const prevMargin = pre.style.margin;
      const prevRadius = pre.style.borderRadius;
      const prevBorder = pre.style.border;

      pre.parentNode?.insertBefore(wrap, pre);
      wrap.appendChild(bar);
      wrap.appendChild(previewBox);
      wrap.appendChild(pre);
      pre.style.margin = "0";
      pre.style.borderRadius = "0";
      pre.style.border = "none";

      // Preserve the user's Source/Preview selection across theme or note-list updates
      let showingPreview = !sourceModeBlocksRef.current.has(blockId);
      if (showingPreview) {
        mountPreview();
        previewBox.style.display = "block";
        pre.style.display = "none";
        toggleBtn.textContent = "Source";
      } else {
        previewBox.style.display = "none";
        pre.style.display = "block";
        toggleBtn.textContent = "Preview";
      }

      toggleBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        showingPreview = !showingPreview;
        if (showingPreview) {
          sourceModeBlocksRef.current.delete(blockId);
          mountPreview();
          previewBox.style.display = "block";
          pre.style.display = "none";
          toggleBtn.textContent = "Source";
        } else {
          sourceModeBlocksRef.current.add(blockId);
          unmountPreview();
          previewBox.style.display = "none";
          pre.style.display = "block";
          toggleBtn.textContent = "Preview";
        }
      });

      cleanups.push(() => {
        unmountPreview();
        delete pre.dataset.htmlRendered;
        pre.style.display = prevDisplay;
        pre.style.margin = prevMargin;
        pre.style.borderRadius = prevRadius;
        pre.style.border = prevBorder;
        if (wrap.parentNode) {
          wrap.parentNode.insertBefore(pre, wrap);
          wrap.remove();
        }
      });
    }

    // 2. ![[chart.html]] file embeds — hydrate ONLY parser-generated placeholder IDs
    if (vaultPath && htmlEmbedPlaceholders.current.size > 0) {
      for (const [embedId, filename] of htmlEmbedPlaceholders.current) {
        const host = container.querySelector<HTMLElement>(`#${CSS.escape(embedId)}`);
        if (!host || !filename) continue;
        const match = resolveHtmlNote(filename);
        const targetPath = match ? match.path : filename;
        // Defense-in-depth: never read or render non-HTML files as executable HTML
        if (!isHtmlFile(targetPath)) {
          host.textContent = `Unsupported HTML embed target: ${filename}`;
          continue;
        }
        cleanups.push(() => {
          host.textContent = "";
        });
        void invoke<string>("read_file", {
          vault: vaultPath,
          path: targetPath,
          expectedExtensions: [".html", ".htm"],
        })
          .then((htmlText) => {
            if (cancelled || !host.isConnected) return;
            host.textContent = "";
            host.style.padding = "0";
            const handle = createSandboxedHtmlIframe(htmlText, {
              minHeight: 80,
              maxHeight: 1200,
              title: filename,
            });
            activeHandles.add(handle);
            host.appendChild(handle.iframe);
          })
          .catch(() => {
            if (!cancelled && host.isConnected) {
              host.textContent = `Could not load ${filename}`;
            }
          });
      }
    }

    return () => {
      cancelled = true;
      for (const fn of cleanups) fn();
      for (const h of activeHandles) h.destroy();
      activeHandles.clear();
    };
  }, [htmlParts, theme, vaultPath, notes]);

  // Handle fallback rendering for images that fail to load
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const images = container.querySelectorAll<HTMLImageElement>("img.grimoire-image-embed");
    images.forEach(img => {
      img.onerror = () => {
        const fallbacksStr = img.dataset.fallbacks;
        if (!fallbacksStr) return;
        const fallbacks = fallbacksStr.split(",");
        const retryCount = parseInt(img.dataset.retry || "0");
        if (retryCount < fallbacks.length) {
          img.dataset.retry = (retryCount + 1).toString();
          img.src = fallbacks[retryCount];
        }
      };
    });
  }, [htmlParts]);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const checkbox = (e.target as HTMLElement).closest('input[type="checkbox"][data-task-index]') as HTMLInputElement | null;
      if (checkbox) {
        e.stopPropagation();
        const taskIndex = Number(checkbox.getAttribute("data-task-index"));
        const st = useStore.getState();
        const targetNoteId = noteId ?? st.activeTabId ?? st.activeNoteId;
        if (!Number.isNaN(taskIndex) && targetNoteId && !st.readOnlyNoteIds.includes(targetNoteId)) {
          const desiredChecked = checkbox.checked;
          void toggleNoteTask(targetNoteId, { taskIndex })
            .then((ok) => {
              if (!ok) checkbox.checked = !desiredChecked;
            })
            .catch((err) => {
              checkbox.checked = !desiredChecked;
              console.error("Failed to toggle task:", err);
            });
        } else {
          e.preventDefault();
        }
        return;
      }
      const htmlOpenBtn = (e.target as HTMLElement).closest("[data-html-open]") as HTMLElement | null;
      if (htmlOpenBtn) {
        e.preventDefault();
        e.stopPropagation();
        const filename = htmlOpenBtn.getAttribute("data-html-open") ?? "";
        if (filename && isHtmlFile(filename)) {
          const lower = filename.toLowerCase();
          const match =
            notes.find((n) => n.path.toLowerCase() === lower) ??
            notes.find((n) => n.path.toLowerCase().endsWith("/" + lower));
          useStore.getState().openNoteRespectingSetting(match ? match.id : filename);
        }
        return;
      }
      const openBtn = (e.target as HTMLElement).closest("[data-excalidraw-open]") as HTMLElement | null;
      if (openBtn) {
        e.preventDefault();
        e.stopPropagation();
        const filename = openBtn.getAttribute("data-excalidraw-open") ?? "";
        if (filename) {
          const lower = filename.toLowerCase();
          const stem = lower.replace(/\.excalidraw$/, "");
          const match = notes.find((n) => {
            const p = n.path.toLowerCase();
            const base = p.split("/").pop() ?? p;
            return p === lower || base === lower || n.title.toLowerCase() === stem;
          });
          useStore.getState().openNoteRespectingSetting(match ? match.id : filename);
        }
        return;
      }
      const card = (e.target as HTMLElement).closest(".grimoire-excalidraw-card") as HTMLElement | null;
      if (card) {
        e.preventDefault();
        e.stopPropagation();
        const filename = card.dataset.file ?? "";
        if (filename) {
          const lower = filename.toLowerCase();
          const stem = lower.replace(/\.excalidraw$/, "");
          const match = notes.find((n) => {
            const p = n.path.toLowerCase();
            const base = p.split("/").pop() ?? p;
            return p === lower || base === lower || n.title.toLowerCase() === stem;
          });
          useStore.getState().openNoteRespectingSetting(match ? match.id : filename);
        }
        return;
      }
      const a = (e.target as HTMLElement).closest("a[data-wikilink]") as HTMLAnchorElement | null;
      if (a) {
        e.preventDefault();
        e.stopPropagation();
        const raw = a.getAttribute("data-raw-target") ?? a.getAttribute("data-target") ?? a.dataset.wikilink ?? "";
        const parsed = parseWikilinkTarget(raw);
        const st = useStore.getState();

        // Same-note heading or block link: [[#Heading]] or [[#^block]]
        if (!parsed.target && (parsed.heading || parsed.blockId)) {
          const activeId = st.activeTabId ?? st.activeNoteId;
          if (!activeId) return;
          const live = st.noteContent.get(activeId) ?? notes.find((n) => n.id === activeId)?.content ?? "";
          const resolved = parsed.blockId
            ? resolveBlockById(live, parsed.blockId)
            : parsed.heading
              ? resolveHeadingSection(live, parsed.heading)
              : null;
          if (resolved?.line != null) {
            useStore.setState({ pendingScrollLine: resolved.line, pendingScrollNoteId: activeId });
          }
          return;
        }

        const lower = parsed.target.toLowerCase();
        const withMd = lower.endsWith(".md") ? lower : `${lower}.md`;
        const note = notes.find(
          (n) =>
            n.title.toLowerCase() === lower ||
            n.path.toLowerCase() === lower ||
            n.path.toLowerCase() === withMd,
        );
        if (!note) return;

        if (parsed.page && note.path.toLowerCase().endsWith(".pdf")) {
          try {
            sessionStorage.setItem(`grimoire:pdf-page:${note.id}`, String(parsed.page));
          } catch {
            // ignore storage errors
          }
          onWikilinkClick(note.id);
          return;
        }

        if (parsed.heading || parsed.blockId) {
          const jumpWithContent = (md: string) => {
            const resolved = parsed.blockId
              ? resolveBlockById(md, parsed.blockId)
              : parsed.heading
                ? resolveHeadingSection(md, parsed.heading)
                : null;
            st.navigateToNote(note.id, resolved?.line);
          };
          const live = st.noteContent.get(note.id) ?? note.content;
          if (live) {
            jumpWithContent(live);
          } else {
            void st.loadNoteContent(note.id).then(() => {
              const loaded = useStore.getState().noteContent.get(note.id) ?? "";
              jumpWithContent(loaded);
            });
          }
          return;
        }

        onWikilinkClick(note.id);
        return;
      }

      const ext = (e.target as HTMLElement).closest("a[href]") as HTMLAnchorElement | null;
      if (ext) {
        const href = ext.getAttribute("href");
        if (href && /^https?:\/\//i.test(href)) {
          e.preventDefault();
          e.stopPropagation();
          window.open(href, "_blank");
        } else if (href && isVaultFileLink(href)) {
          e.preventDefault();
          e.stopPropagation();
          void openVaultFileLink(href, noteId ?? "");
        }
      }
    },
    [noteId, notes, onWikilinkClick]
  );

  return (
    <div
      ref={containerRef}
      style={{ flex: 1, background: "var(--bg)", minHeight: 0 }}
      onClick={handleClick}
    >
      {/* Same box as the editor's .grimoire-prose (padding, width, font) so
          Reading mode lines up with Edit mode; see .grimoire-reading-view. */}
      <div
        className="grimoire-reading-view"
        style={{ maxWidth: readableLineLength ? "var(--readable-max-width, 700px)" : "none" }}
      >
        {segments.map((seg, i) =>
          seg.type === "query" ? (
            <QueryBlock key={i} query={seg.content} lang={seg.lang} onNoteClick={(id) => useStore.getState().openNoteRespectingSetting(id)} />
          ) : seg.type === "structured-query" ? (
            <StructuredQueryBlock key={i} lang={seg.lang} query={seg.content} />
          ) : (
            <div
              key={i}
              className="grimoire-prose"
              style={{ padding: 0, maxWidth: "none" }}
              dangerouslySetInnerHTML={{ __html: sanitizeHtml(htmlParts[i] ?? "") }}
            />
          )
        )}
      </div>

      <style>{`
        .grimoire-preview-link {
          color: var(--lavender);
          text-decoration: underline dotted;
          cursor: pointer;
        }
        .grimoire-preview-link:hover { color: var(--blue); }
        .grimoire-highlight, .grimoire-prose mark {
          background: rgba(249, 226, 175, 0.25);
          color: var(--yellow);
          padding: 1px 3px;
          border-radius: 3px;
        }
        .grimoire-prose .task-list-item {
          list-style: none;
          margin-left: -18px;
          padding-left: 4px;
        }
        .grimoire-prose .task-list-item.checked {
          color: var(--muted);
          text-decoration: line-through;
        }
        .grimoire-prose .task-list-item input[type="checkbox"] {
          margin-right: 6px;
          accent-color: var(--mauve);
        }
        .grimoire-prose img.grimoire-image-embed {
          max-width: 100%;
          border-radius: 6px;
          margin: 0.8em 0;
        }
        .grimoire-excalidraw-embed {
          margin: 0.8em 0;
          border: 1px solid var(--overlay);
          border-radius: 6px;
          overflow: hidden;
          min-height: 400px;
          cursor: pointer;
        }
        .grimoire-excalidraw-card {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 12px;
          margin: 4px 0;
          background: rgba(var(--accent-rgb), 0.08);
          border: 1px solid var(--mauve);
          border-radius: 6px;
          cursor: pointer;
          font-size: 13px;
          color: var(--mauve);
          transition: background 0.15s;
        }
        .grimoire-excalidraw-card:hover {
          background: rgba(var(--accent-rgb), 0.16);
        }
        .grimoire-excalidraw-card-icon {
          font-size: 14px;
        }
        .grimoire-excalidraw-card-ext {
          opacity: 0.6;
          font-size: 11px;
        }
        .grimoire-prose > p,
        .grimoire-prose > pre,
        .grimoire-prose > table,
        .grimoire-prose > blockquote {
          content-visibility: auto;
          contain-intrinsic-size: auto 64px;
        }
        .grimoire-prose pre { position: relative; }
        .grimoire-preview-copy {
          position: absolute;
          top: 8px;
          right: 8px;
          background: var(--overlay, #313244);
          border: none;
          cursor: pointer;
          color: var(--subtext, #a6adc8);
          padding: 4px 6px;
          border-radius: 4px;
          display: inline-flex;
          align-items: center;
          line-height: 1;
          opacity: 0;
          transition: opacity 0.15s, color 0.15s;
        }
        .grimoire-prose pre:hover .grimoire-preview-copy { opacity: 1; }
        .grimoire-preview-copy:hover { color: var(--text, #cdd6f4); }
      `}</style>
    </div>
  );
}
