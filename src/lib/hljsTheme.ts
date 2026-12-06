/**
 * Theme-aware highlight.js color scheme. Dark app themes get atom-one-dark,
 * light themes (Latte, Gruvbox Light, Solarized Light) get atom-one-light —
 * previously the dark scheme was statically imported everywhere, so code
 * blocks rendered dark-on-light colors on light themes.
 *
 * Both stylesheets target the same `.hljs` selectors, so only one may be in
 * the document at a time: they're imported as inline strings and swapped in
 * a single managed <style> element.
 */
import darkCss from "highlight.js/styles/atom-one-dark.css?inline";
import lightCss from "highlight.js/styles/atom-one-light.css?inline";
import { isLightTheme } from "./lazyRender";

// Obsidian (Prism) colors more token types than atom-one-dark does — most
// noticeably function parameters, operators, punctuation and member access.
// highlight.js only wraps the token classes below in spans, so CSS can only
// reach those (operators/punctuation are NOT emitted by hljs for Python, so
// they unavoidably stay plain text). These augment rules are appended AFTER
// the base theme so they win on equal specificity, fleshing out the palette
// for the classes hljs DOES emit — params, member access, operators (where a
// grammar emits them), variables, properties — to approximate Obsidian.
const darkAugment = `
.hljs-params { color: #e5c07b; }
.hljs-built_in { color: #56b6c2; }
.hljs-operator { color: #56b6c2; }
.hljs-punctuation { color: #828997; }
.hljs-property, .hljs-attr { color: #e06c75; }
.hljs-variable, .hljs-template-variable { color: #e06c75; }
.hljs-title.function_ { color: #61afef; }
`;

const lightAugment = `
.hljs-params { color: #b76b01; }
.hljs-built_in { color: #0184bc; }
.hljs-operator { color: #0184bc; }
.hljs-punctuation { color: #a0a1a7; }
.hljs-property, .hljs-attr { color: #e45649; }
.hljs-variable, .hljs-template-variable { color: #e45649; }
.hljs-title.function_ { color: #4078f2; }
`;

let styleEl: HTMLStyleElement | null = null;
let currentVariant: "light" | "dark" | null = null;

export function applyHljsTheme(theme: string): void {
  const variant = isLightTheme(theme) ? "light" : "dark";
  if (variant === currentVariant) return;
  currentVariant = variant;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "grimoire-hljs-theme";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = variant === "light"
    ? lightCss + lightAugment
    : darkCss + darkAugment;
}
