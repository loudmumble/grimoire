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
  "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob: https: http:; font-src data: https:; connect-src 'none'; form-action 'none'; base-uri 'none';";

export interface BuildSandboxOptions {
  frameId: string;
  themeVars?: Record<string, string>;
  autoResize?: boolean;
  /** Optional hook to turn inline JS into a revocable blob: URL (used on non-Electron web/Capacitor). */
  createScriptUrl?: (code: string) => string;
}

const INLINE_SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

function externalizeInlineScripts(
  html: string,
  createScriptUrl: (code: string) => string,
): string {
  return html.replace(INLINE_SCRIPT_RE, (full, attrs: string, code: string) => {
    // Preserve external script tags (though CSP blocks remote hosts) and non-JS data scripts
    if (/\bsrc\s*=/i.test(attrs)) return full;
    const typeMatch = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i);
    if (typeMatch) {
      const t = typeMatch[1].toLowerCase();
      if (t !== "text/javascript" && t !== "application/javascript" && t !== "module") {
        return full;
      }
    }
    if (!code.trim()) return "";
    const url = createScriptUrl(code);
    return `<script${attrs} src="${url}"></script>`;
  });
}

export function buildSandboxedHtmlDocument(
  rawHtml: string,
  opts: BuildSandboxOptions,
): string {
  const vars = opts.themeVars ?? readCurrentThemeVars();
  const varDecls = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");

  const baseStyle = `<style data-grimoire-sandbox-base>
:root {
${varDecls}
  color-scheme: dark light;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  color: var(--text, #cdd6f4);
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  font-size: 14px;
  line-height: 1.5;
}
body { padding: 12px; overflow-x: auto; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid var(--overlay, #45475a); padding: 6px 10px; text-align: left; }
th { background: var(--surface, #313244); font-weight: 600; }
svg, canvas, img { max-width: 100%; }
</style>`;

  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}" />`;
  const safeFrameId = JSON.stringify(opts.frameId);
  const resizeCode = `(function () {
  var id = ${safeFrameId};
  function sendHeight() {
    var body = document.body;
    var html = document.documentElement;
    if (!body || !html) return;
    var h = Math.max(body.scrollHeight, body.offsetHeight, html.scrollHeight);
    try {
      window.parent.postMessage({ type: "grimoire-html-resize", frameId: id, height: h }, "*");
    } catch (e) {}
  }
  window.addEventListener("load", sendHeight);
  window.addEventListener("resize", sendHeight);
  if (typeof ResizeObserver !== "undefined") {
    var ro = new ResizeObserver(sendHeight);
    if (document.documentElement) ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
  }
  setTimeout(sendHeight, 0);
  setTimeout(sendHeight, 120);
})();`;

  const resizeScript =
    opts.autoResize !== false
      ? opts.createScriptUrl
        ? `<script data-grimoire-sandbox-resize src="${opts.createScriptUrl(resizeCode)}"></script>`
        : `<script data-grimoire-sandbox-resize>\n${resizeCode}\n</script>`
      : "";

  const processedHtml = opts.createScriptUrl
    ? externalizeInlineScripts(rawHtml, opts.createScriptUrl)
    : rawHtml;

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
    if (resizeScript) {
      if (/<\/body>/i.test(doc)) {
        doc = doc.replace(/<\/body>/i, `${resizeScript}\n</body>`);
      } else {
        doc = `${doc}\n${resizeScript}`;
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
${resizeScript}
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
  const frameId = `grimoire-html-${++frameCounter}-${Math.random().toString(36).slice(2, 10)}`;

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
  let destroyed = false;

  const onMessage = (e: MessageEvent) => {
    if (destroyed || !autoResize) return;
    if (e.source !== iframe.contentWindow) return;
    const data = e.data as { type?: string; frameId?: string; height?: unknown } | null;
    if (!data || data.type !== "grimoire-html-resize" || data.frameId !== frameId) return;
    const h = Number(data.height);
    if (!Number.isFinite(h) || h <= 0) return;
    const clamped = Math.min(maxHeight, Math.max(minHeight, Math.ceil(h) + 2));
    iframe.style.height = `${clamped}px`;
  };

  if (autoResize && typeof window !== "undefined") {
    window.addEventListener("message", onMessage);
  }

  function loadHtml(rawHtml: string): void {
    if (destroyed) return;
    const myVer = ++version;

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
