/**
 * Sandboxed HTML rendering utilities for Grimoire.
 *
 * Used by:
 *  - Fenced ```html / ```html-preview / ```html-render blocks in Milkdown & Reading Mode
 *  - Embedded ![[chart.html]] files in Milkdown & Reading Mode
 *  - First-class .html / .htm files in HtmlViewer
 *
 * Security model:
 *  - Every preview runs inside <iframe sandbox="allow-scripts"> WITHOUT
 *    allow-same-origin, allow-top-navigation, allow-popups, or allow-forms.
 *  - Loaded via a Blob URL with an explicit inner Content-Security-Policy that
 *    allows inline scripts/styles for local charts/visuals while blocking
 *    network exfiltration (connect-src 'none'), forms, and base-uri hijacks.
 *  - Auto-resize messages are authenticated by both event.source === iframe.contentWindow
 *    and a per-frame random nonce.
 */

export const HTML_FENCE_LANGUAGES = new Set([
  "html",
  "html-preview",
  "html-render",
  "html-widget",
]);

export function isHtmlFenceLanguage(lang: string): boolean {
  return HTML_FENCE_LANGUAGES.has(lang.trim().toLowerCase());
}

const THEME_VAR_NAMES = [
  "--bg",
  "--surface",
  "--surface0",
  "--overlay",
  "--text",
  "--subtext",
  "--muted",
  "--accent",
  "--lavender",
  "--blue",
  "--green",
  "--peach",
  "--red",
  "--yellow",
  "--mauve",
  "--teal",
  "--font-sans",
  "--font-mono",
] as const;

export function readCurrentThemeVars(): Record<string, string> {
  if (typeof window === "undefined" || typeof document === "undefined") return {};
  const computed = window.getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};
  for (const name of THEME_VAR_NAMES) {
    const val = computed.getPropertyValue(name).trim();
    if (val) vars[name] = val;
  }
  return vars;
}

const SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';";

export interface BuildSandboxOptions {
  frameId: string;
  themeVars?: Record<string, string>;
  autoResize?: boolean;
  /** Optional hook to turn inline JS into a revocable blob: URL (used on non-Electron web/Capacitor). */
  createScriptUrl?: (code: string) => string;
}

const INLINE_SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const INLINE_HANDLER_TAG_RE = /<([a-zA-Z][a-zA-Z0-9:-]*)(\s[^>]*?)(\/?)>/g;
const INLINE_HANDLER_ATTR_RE = /\s+(on[a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

/** Events defined on <body> that HTML forwards to `window` rather than firing on body. */
const WINDOW_BODY_EVENTS = new Set([
  "load",
  "resize",
  "scroll",
  "hashchange",
  "popstate",
  "beforeunload",
  "unload",
  "pageshow",
  "pagehide",
  "online",
  "offline",
  "message",
  "messageerror",
  "storage",
  "error",
  "unhandledrejection",
  "rejectionhandled",
  "afterprint",
  "beforeprint",
  "languagechange",
]);

function decodeHtmlAttr(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

interface InlineHandlerBinding {
  target: "window" | string;
  event: string;
  code: string;
}

function buildSingleHandlerBinderCode(b: InlineHandlerBinding): string {
  const ev = JSON.stringify(b.event);
  if (b.target === "window") {
    if (b.event === "error") {
      return `(function(){window.addEventListener("error",function(event){var res=(function(event,source,lineno,colno,error){\n${b.code}\n}).call(window,event.message,event.filename,event.lineno,event.colno,event.error);if(res===true)event.preventDefault();});})();`;
    }
    return `(function(){window.addEventListener(${ev},function(event){var res=(function(event){\n${b.code}\n}).call(window,event);if(res===false)event.preventDefault();});})();`;
  }
  const sel = JSON.stringify(`[${b.target}="1"]`);
  return `(function(){document.querySelectorAll(${sel}).forEach(function(el){el.addEventListener(${ev},function(event){var res=(function(event){\n${b.code}\n}).call(el,event);if(res===false)event.preventDefault();});});})();`;
}

function externalizeViaRegexFallback(
  html: string,
  createScriptUrl: (code: string) => string,
): { html: string; handlerScriptTag: string } {
  let processed = html.replace(INLINE_SCRIPT_RE, (full, attrs: string, code: string) => {
    if (/\b(?:src|href|xlink:href)\s*=/i.test(attrs)) return full;
    const typeMatch = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i);
    if (typeMatch) {
      const t = typeMatch[1].toLowerCase();
      if (t !== "text/javascript" && t !== "application/javascript" && t !== "module") {
        return full;
      }
    }
    if (!code.trim()) return "";
    return `<script${attrs} src="${createScriptUrl(code)}"></script>`;
  });

  const styleBlocks: string[] = [];
  processed = processed.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => {
    styleBlocks.push(m);
    return `<!--__GRIMOIRE_STYLE_${styleBlocks.length - 1}__-->`;
  });

  const bindings: InlineHandlerBinding[] = [];
  let handlerIdx = 0;

  processed = processed.replace(INLINE_HANDLER_TAG_RE, (full, tagName: string, attrs: string, selfClose: string) => {
    if (!/\bon[a-z]+\s*=/i.test(attrs)) return full;
    const isBody = tagName.toLowerCase() === "body";
    let elemAttr: string | null = null;
    const cleanedAttrs = attrs.replace(
      INLINE_HANDLER_ATTR_RE,
      (_m, evAttr: string, dq: string | undefined, sq: string | undefined, uq: string | undefined) => {
        const rawCode = decodeHtmlAttr(dq ?? sq ?? uq ?? "").trim();
        if (!rawCode) return "";
        const evName = evAttr.slice(2).toLowerCase();
        if (isBody && WINDOW_BODY_EVENTS.has(evName)) {
          bindings.push({ target: "window", event: evName, code: rawCode });
          return "";
        }
        if (!elemAttr) {
          elemAttr = `data-grimoire-ev-${++handlerIdx}`;
        }
        bindings.push({ target: elemAttr, event: evName, code: rawCode });
        return "";
      },
    );
    if (!elemAttr && cleanedAttrs === attrs) return full;
    return elemAttr
      ? `<${tagName}${cleanedAttrs} ${elemAttr}="1"${selfClose}>`
      : `<${tagName}${cleanedAttrs}${selfClose}>`;
  });

  processed = processed.replace(/<!--__GRIMOIRE_STYLE_(\d+)__-->/g, (_m, idx) => styleBlocks[Number(idx)] ?? "");

  if (bindings.length === 0) {
    return { html: processed, handlerScriptTag: "" };
  }
  const tags = bindings.map((b) => {
    const binderUrl = createScriptUrl(buildSingleHandlerBinderCode(b));
    return `<script data-grimoire-sandbox-handlers src="${binderUrl}"></script>`;
  });
  return {
    html: processed,
    handlerScriptTag: tags.join("\n"),
  };
}

export function buildSandboxedHtmlDocument(
  rawHtml: string,
  opts: BuildSandboxOptions,
): string {
  const vars = opts.themeVars ?? readCurrentThemeVars();
  const varDecls = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");

  const autoResize = opts.autoResize !== false;
  const baseStyleCss = `:root {
${varDecls}
  color-scheme: dark light;
}
*, *::before, *::after { box-sizing: border-box; }
html {
  margin: 0;
  padding: 0;
  background: transparent;
  ${autoResize ? "height: auto;" : "height: 100%;"}
}
body {
  margin: 0;
  padding: 12px;
  background: transparent;
  color: var(--text, #cdd6f4);
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  font-size: 14px;
  line-height: 1.5;
  overflow-x: auto;
  ${autoResize ? "height: fit-content; min-height: 0;" : "min-height: 100%;"}
}
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid var(--overlay, #45475a); padding: 6px 10px; text-align: left; }
th { background: var(--surface, #313244); font-weight: 600; }
svg, canvas, img { max-width: 100%; }`;
  const baseStyle = `<style data-grimoire-sandbox-base>\n${baseStyleCss}\n</style>`;

  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}" />`;
  const safeFrameId = JSON.stringify(opts.frameId);
  // Measure intrinsic body height (independent of iframe viewport height) and
  // only post when the rounded height actually changes — prevents feedback loops
  // and allows shrinking when content is removed.
  const resizeCode = `(function () {
  var id = ${safeFrameId};
  var lastHeight = -1;
  function measureIntrinsicHeight() {
    var body = document.body;
    if (!body) return 0;
    var rect = body.getBoundingClientRect();
    var h = Math.ceil(rect.height);
    if (body.scrollHeight > h && body.scrollHeight !== window.innerHeight) {
      h = Math.ceil(body.scrollHeight);
    }
    return h;
  }
  function sendHeight() {
    var h = measureIntrinsicHeight();
    if (!h || h === lastHeight) return;
    lastHeight = h;
    try {
      window.parent.postMessage({ type: "grimoire-html-resize", frameId: id, height: h }, "*");
    } catch (e) {}
  }
  window.addEventListener("load", sendHeight);
  if (typeof ResizeObserver !== "undefined" && document.body) {
    new ResizeObserver(sendHeight).observe(document.body);
  }
  if (typeof MutationObserver !== "undefined" && document.body) {
    new MutationObserver(sendHeight).observe(document.body, { childList: true, subtree: true, attributes: true });
  }
  setTimeout(sendHeight, 0);
  setTimeout(sendHeight, 120);
})();`;

  // Prefer inert HTML parsing via DOMParser when available (browser/Electron/Capacitor):
  // - Guarantees CSP <meta> is placed first in <head> before any author markup
  // - Properly decodes HTML character references, unquoted attrs, and encoded > in on* handlers
  if (typeof DOMParser !== "undefined") {
    const parser = new DOMParser();
    const trimmed = rawHtml.trim();
    const isFullDoc = /^<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed);
    const parsed = parser.parseFromString(
      isFullDoc ? rawHtml : `<!DOCTYPE html><html><head><meta charset="utf-8" /></head><body>${rawHtml}</body></html>`,
      "text/html",
    );

    // Ensure <meta http-equiv="Content-Security-Policy"> and base style sit FIRST in <head>
    const head = parsed.head ?? parsed.documentElement.insertBefore(parsed.createElement("head"), parsed.documentElement.firstChild);
    const metaEl = parsed.createElement("meta");
    metaEl.setAttribute("http-equiv", "Content-Security-Policy");
    metaEl.setAttribute("content", SANDBOX_CSP);
    const styleEl = parsed.createElement("style");
    styleEl.setAttribute("data-grimoire-sandbox-base", "");
    styleEl.textContent = baseStyleCss;
    head.insertBefore(styleEl, head.firstChild);
    head.insertBefore(metaEl, head.firstChild);

    if (opts.createScriptUrl) {
      // Externalize inline <script> elements and inline on* event-handler attributes
      const SVG_NS = "http://www.w3.org/2000/svg";
      const XLINK_NS = "http://www.w3.org/1999/xlink";
      const scripts = Array.from(parsed.querySelectorAll("script"));
      for (const sc of scripts) {
        const isSvgScript = sc.namespaceURI === SVG_NS;
        if (
          isSvgScript
            ? sc.hasAttribute("href") || sc.hasAttributeNS(XLINK_NS, "href")
            : sc.hasAttribute("src")
        ) {
          continue;
        }
        const t = (sc.getAttribute("type") ?? "").trim().toLowerCase();
        if (t && t !== "text/javascript" && t !== "application/javascript" && t !== "module") continue;
        const code = sc.textContent ?? "";
        if (!code.trim()) {
          sc.remove();
          continue;
        }
        sc.textContent = "";
        sc.setAttribute(isSvgScript ? "href" : "src", opts.createScriptUrl(code));
      }

      const bindings: InlineHandlerBinding[] = [];
      let handlerIdx = 0;
      const allEls = Array.from(parsed.querySelectorAll("*"));
      for (const el of allEls) {
        const isBody = el.tagName === "BODY";
        let elemAttr: string | null = null;
        for (const attr of Array.from(el.attributes)) {
          if (!/^on[a-z]+$/i.test(attr.name)) continue;
          const rawCode = attr.value.trim();
          el.removeAttribute(attr.name);
          if (!rawCode) continue;
          const evName = attr.name.slice(2).toLowerCase();
          if (isBody && WINDOW_BODY_EVENTS.has(evName)) {
            bindings.push({ target: "window", event: evName, code: rawCode });
          } else {
            if (!elemAttr) {
              elemAttr = `data-grimoire-ev-${++handlerIdx}`;
              el.setAttribute(elemAttr, "1");
            }
            bindings.push({ target: elemAttr, event: evName, code: rawCode });
          }
        }
      }

      if (bindings.length > 0 && parsed.body) {
        for (const b of bindings) {
          const binderEl = parsed.createElement("script");
          binderEl.setAttribute("data-grimoire-sandbox-handlers", "");
          binderEl.setAttribute("src", opts.createScriptUrl(buildSingleHandlerBinderCode(b)));
          parsed.body.appendChild(binderEl);
        }
      }
    }

    if (autoResize && parsed.body) {
      const resizeEl = parsed.createElement("script");
      resizeEl.setAttribute("data-grimoire-sandbox-resize", "");
      if (opts.createScriptUrl) {
        resizeEl.setAttribute("src", opts.createScriptUrl(resizeCode));
      } else {
        resizeEl.textContent = resizeCode;
      }
      parsed.body.appendChild(resizeEl);
    }

    return `<!DOCTYPE html>\n${parsed.documentElement.outerHTML}`;
  }

  // Fallback for non-DOM environments (e.g. Node unit tests)
  const resizeScript = autoResize
    ? opts.createScriptUrl
      ? `<script data-grimoire-sandbox-resize src="${opts.createScriptUrl(resizeCode)}"></script>`
      : `<script data-grimoire-sandbox-resize>\n${resizeCode}\n</script>`
    : "";

  const { html: processedHtml, handlerScriptTag } = opts.createScriptUrl
    ? externalizeViaRegexFallback(rawHtml, opts.createScriptUrl)
    : { html: rawHtml, handlerScriptTag: "" };

  const injectedBodyScripts = [handlerScriptTag, resizeScript].filter(Boolean).join("\n");

  const trimmed = processedHtml.trim();
  const isFullDoc = /^<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed);

  if (isFullDoc) {
    let doc = processedHtml;
    if (/<head[\s>]/i.test(doc)) {
      doc = doc.replace(/<head([^>]*)>/i, `<head$1>\n${cspMeta}\n${baseStyle}`);
    } else if (/<html[\s>]/i.test(doc)) {
      doc = doc.replace(/<html([^>]*)>/i, `<html$1>\n<head>${cspMeta}\n${baseStyle}</head>`);
    } else {
      doc = `${cspMeta}\n${baseStyle}\n${doc}`;
    }
    if (injectedBodyScripts) {
      if (/<\/body>/i.test(doc)) {
        doc = doc.replace(/<\/body>/i, `${injectedBodyScripts}\n</body>`);
      } else {
        doc = `${doc}\n${injectedBodyScripts}`;
      }
    }
    return doc;
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
${cspMeta}
${baseStyle}
</head>
<body>
${processedHtml}
${injectedBodyScripts}
</body>
</html>`;
}

export interface SandboxedIframeHandle {
  iframe: HTMLIFrameElement;
  update: (rawHtml: string) => void;
  destroy: () => void;
}

export interface SandboxedIframeOptions {
  minHeight?: number;
  maxHeight?: number;
  fixedHeight?: string;
  autoResize?: boolean;
  title?: string;
}

let frameCounter = 0;

function generateSandboxFrameId(): string {
  if (typeof crypto !== "undefined") {
    if (typeof crypto.randomUUID === "function") {
      return `grimoire-html-${crypto.randomUUID().replace(/-/g, "")}`;
    }
    if (typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      return `grimoire-html-${hex}`;
    }
  }
  return `grimoire-html-${++frameCounter}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getElectronInvoke(): ((ch: string, args: unknown) => Promise<unknown>) | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { electronAPI?: { invoke?: (ch: string, args: unknown) => Promise<unknown> } }).electronAPI;
  return typeof api?.invoke === "function" ? api.invoke.bind(api) : null;
}

export function createSandboxedHtmlIframe(
  initialHtml: string,
  opts: SandboxedIframeOptions = {},
): SandboxedIframeHandle {
  const minHeight = opts.minHeight ?? 60;
  const maxHeight = opts.maxHeight ?? 1400;
  const autoResize = opts.autoResize ?? !opts.fixedHeight;
  const frameId = generateSandboxFrameId();

  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.title = opts.title ?? "Sandboxed HTML preview";
  iframe.style.width = "100%";
  iframe.style.border = "none";
  iframe.style.display = "block";
  iframe.style.background = "transparent";
  iframe.style.height = opts.fixedHeight ?? `${Math.max(minHeight, 120)}px`;

  const electronInvoke = getElectronInvoke();
  let currentBlobUrls: string[] = [];
  let version = 0;
  let lastAppliedHeight = -1;
  let destroyed = false;

  const onMessage = (e: MessageEvent) => {
    if (destroyed || !autoResize) return;
    if (e.source !== iframe.contentWindow) return;
    const data = e.data as { type?: string; frameId?: string; height?: unknown } | null;
    if (!data || data.type !== "grimoire-html-resize" || data.frameId !== frameId) return;
    const h = Number(data.height);
    if (!Number.isFinite(h) || h <= 0) return;
    const clamped = Math.min(maxHeight, Math.max(minHeight, Math.ceil(h)));
    if (clamped === lastAppliedHeight) return;
    lastAppliedHeight = clamped;
    iframe.style.height = `${clamped}px`;
  };

  if (autoResize && typeof window !== "undefined") {
    window.addEventListener("message", onMessage);
  }

  function loadHtml(rawHtml: string): void {
    if (destroyed) return;
    const myVer = ++version;
    lastAppliedHeight = -1;

    if (electronInvoke) {
      const doc = buildSandboxedHtmlDocument(rawHtml, { frameId, autoResize });
      void electronInvoke("html-sandbox:register", { id: frameId, html: doc })
        .then(() => {
          if (destroyed || myVer !== version) return;
          iframe.src = `grimoire-sandbox://frame/${frameId}?v=${myVer}`;
        })
        .catch(() => { /* best-effort */ });
      return;
    }

    const nextUrls: string[] = [];
    const createScriptUrl = (code: string) => {
      const url = URL.createObjectURL(new Blob([code], { type: "text/javascript;charset=utf-8" }));
      nextUrls.push(url);
      return url;
    };
    const doc = buildSandboxedHtmlDocument(rawHtml, { frameId, autoResize, createScriptUrl });
    const prevUrls = currentBlobUrls;
    const docUrl = URL.createObjectURL(new Blob([doc], { type: "text/html;charset=utf-8" }));
    nextUrls.push(docUrl);
    currentBlobUrls = nextUrls;
    iframe.src = docUrl;
    if (prevUrls.length > 0) {
      setTimeout(() => {
        for (const u of prevUrls) URL.revokeObjectURL(u);
      }, 500);
    }
  }

  loadHtml(initialHtml);

  return {
    iframe,
    update: loadHtml,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (autoResize && typeof window !== "undefined") {
        window.removeEventListener("message", onMessage);
      }
      if (electronInvoke) {
        void electronInvoke("html-sandbox:unregister", { id: frameId }).catch(() => { /* best-effort */ });
      }
      for (const u of currentBlobUrls) URL.revokeObjectURL(u);
      currentBlobUrls = [];
      iframe.src = "about:blank";
    },
  };
}
