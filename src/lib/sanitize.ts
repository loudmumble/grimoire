import DOMPurify from "dompurify";

/**
 * Sanitize HTML for safe rendering via DOMPurify.
 * Configured to allow KaTeX math, Mermaid SVG diagrams, wikilink attributes,
 * task list checkboxes, media embeds (img/video/audio/iframe), and all standard
 * markdown output.
 */
// Iframes are only produced for embedded vault PDFs (![[file.pdf]]). Anything
// else (raw <iframe src="https://..."> in a note) would let a note load and
// script a remote page inside the app, so drop iframes not pointing at a vault
// file served by the app's own asset scheme.
export function isVaultAssetSrc(src: string): boolean {
  const clean = src.split(/[?#]/)[0];
  if (clean.split(/[\\/]/).includes("..")) return false;
  if (!/\.pdf$/i.test(clean)) return false;
  if (clean.startsWith("grimoire-asset://")) return true;
  try {
    const parsed = new URL(clean);
    if ((parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname === "localhost") {
      return parsed.pathname.startsWith("/_capacitor_file_/");
    }
  } catch {
    return false;
  }
  return false;
}

const MEDIA_TAGS = new Set(["IMG", "VIDEO", "AUDIO", "SOURCE", "IFRAME"]);

/** A picture, video, sound or PDF served by the app's own asset scheme. */
export function isAssetSchemeSrc(src: string): boolean {
  return src.startsWith("grimoire-asset://") && !src.split(/[?#]/)[0].split(/[\\/]/).includes("..");
}

let hookInstalled = false;
function installHooks(): void {
  if (hookInstalled) return;
  hookInstalled = true;
  // DOMPurify drops URL schemes it doesn't know, which removed the src of every
  // vault picture, video and PDF in Reading mode. Which files the scheme may
  // serve is decided in the main process.
  DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
    if (data.attrName === "src" && MEDIA_TAGS.has(node.nodeName) && isAssetSchemeSrc(data.attrValue)) {
      data.forceKeepAttr = true;
    }
  });
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.nodeName === "IFRAME") {
      const el = node as Element;
      const src = el.getAttribute("src") || "";
      if (!isVaultAssetSrc(src)) {
        node.parentNode?.removeChild(node);
      } else {
        // Chromium refuses to show a PDF in a sandboxed frame, so desktop embeds
        // were blank. The asset scheme only gets here with a .pdf in the vault.
        if (isAssetSchemeSrc(src)) el.removeAttribute("sandbox");
        else el.setAttribute("sandbox", "");
      }
    }
  });
}

export function sanitizeHtml(dirty: string): string {
  installHooks();
  return DOMPurify.sanitize(dirty, {
    ADD_TAGS: [
      // KaTeX math elements
      "math", "semantics", "mrow", "mi", "mn", "mo", "ms", "mtext",
      "mfrac", "msqrt", "mroot", "msub", "msup", "msubsup",
      "munder", "mover", "munderover", "mtable", "mtr", "mtd",
      "menclose", "mspace", "mphantom", "mpadded",
      "annotation", "annotation-xml",
      // SVG elements for Mermaid diagrams
      "svg", "g", "path", "circle", "rect", "line", "polyline", "polygon",
      "text", "tspan", "defs", "clipPath", "marker", "use", "symbol",
      "desc", "title",
      "linearGradient", "radialGradient", "stop", "pattern", "mask",
      "filter", "feGaussianBlur", "feOffset", "feMerge", "feMergeNode",
      // Media embeds + standard markdown images
      "iframe", "video", "audio", "source",
    ],
    ADD_ATTR: [
      // SVG attributes
      "viewBox", "xmlns", "fill", "stroke", "stroke-width", "stroke-dasharray",
      "d", "cx", "cy", "r", "rx", "ry", "x", "y", "x1", "y1", "x2", "y2",
      "points", "transform", "text-anchor", "dominant-baseline",
      "font-size", "font-family", "clip-path",
      "marker-end", "marker-start", "marker-mid", "opacity",
      "offset", "stop-color", "stop-opacity",
      "gradientTransform", "gradientUnits",
      "patternUnits", "patternContentUnits",
      "stdDeviation", "dx", "dy", "result", "in",
      // KaTeX attributes
      "mathvariant", "encoding", "accent", "accentunder",
      "columnalign", "columnspacing", "displaystyle",
      "lspace", "rspace", "stretchy", "symmetric",
      "fence", "separator", "minsize", "maxsize",
      // Media attributes (img/video/audio/iframe/source)
      "loading", "controls", "autoplay", "muted", "loop", "playsinline",
      "src", "type", "allowfullscreen", "sandbox",
      // Image embed plugin decoration attribute
      "data-src-resolved", "data-embed",
    ],
    ALLOW_DATA_ATTR: true,
    ALLOW_ARIA_ATTR: true,
    FORCE_BODY: true,
  });
}

/**
 * Sanitize untrusted HTML (clipboard, rendered markdown) and parse it into an
 * inert element. DOMParser documents never run scripts or fetch resources, so
 * nothing in the input executes before ProseMirror reads the nodes.
 */
export function parseSanitizedHtml(dirty: string): HTMLElement {
  const doc = new window.DOMParser().parseFromString(sanitizeHtml(dirty), "text/html");
  return doc.body;
}
