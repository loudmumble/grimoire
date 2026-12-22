/**
 * Lazy loaders for heavy render libraries — KaTeX (259KB) and Mermaid (533KB)
 * load only when content needs them. Shared by the reading-mode preview
 * (MarkdownPreview) and the Edit-mode live decorations (mathPlugin,
 * codeBlockPlugin mermaid preview).
 */

let katexModule: typeof import("katex") | null = null;
let katexLoading: Promise<typeof import("katex")> | null = null;
const katexListeners = new Set<() => void>();

/** Synchronous access — null until the module has loaded. */
export function getLoadedKatex(): typeof import("katex") | null {
  return katexModule;
}

/** Register a callback for when KaTeX finishes loading. Returns unsubscribe. */
export function onKatexLoad(fn: () => void): () => void {
  if (katexModule) {
    fn();
    return () => undefined;
  }
  katexListeners.add(fn);
  return () => katexListeners.delete(fn);
}

export function getKatex(): Promise<typeof import("katex")> {
  if (katexModule) return Promise.resolve(katexModule);
  if (!katexLoading) {
    katexLoading = import("katex").then(m => {
      katexModule = m;
      // Inject KaTeX CSS via link tag
      if (!document.querySelector('link[href*="katex"]')) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = new URL("katex/dist/katex.min.css", import.meta.url).href;
        document.head.appendChild(link);
      }
      katexListeners.forEach(fn => fn());
      katexListeners.clear();
      return m;
    });
  }
  return katexLoading;
}

let mermaidModule: typeof import("mermaid") | null = null;
let mermaidLoading: Promise<typeof import("mermaid")> | null = null;
let mermaidCurrentTheme: string | null = null;

export function isLightTheme(theme: string): boolean {
  return theme.includes("latte") || theme.includes("light") || theme === "solarized-light";
}

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/** Mermaid theme variables resolved from the ACTIVE theme's CSS palette —
 *  previously hardcoded to Catppuccin hexes, clashing on Nord/Gruvbox/etc. */
function mermaidThemeConfig(appTheme: string) {
  const light = isLightTheme(appTheme);
  return {
    // Labels as SVG text. HTML labels live in <foreignObject>, which the
    // sanitizer strips, leaving every box in the diagram empty.
    htmlLabels: false,
    theme: light ? ("default" as const) : ("dark" as const),
    themeVariables: {
      primaryColor: cssVar("--mauve", light ? "#8839ef" : "#cba6f7"),
      primaryTextColor: cssVar("--text", light ? "#4c4f69" : "#cdd6f4"),
      primaryBorderColor: cssVar("--overlay0", light ? "#9ca0b0" : "#585b70"),
      lineColor: cssVar("--lavender", light ? "#7287fd" : "#b4befe"),
      secondaryColor: cssVar("--surface0", light ? "#e6e9ef" : "#313244"),
      tertiaryColor: cssVar("--mantle", light ? "#eff1f5" : "#181825"),
    },
  };
}

export function getMermaid(appTheme = "dark"): Promise<typeof import("mermaid")> {
  if (mermaidModule) {
    // Re-initialize when the app theme changes so diagram colors follow it
    if (mermaidCurrentTheme !== appTheme) {
      mermaidCurrentTheme = appTheme;
      mermaidModule.default.initialize({ startOnLoad: false, ...mermaidThemeConfig(appTheme) });
    }
    return Promise.resolve(mermaidModule);
  }
  if (!mermaidLoading) {
    mermaidLoading = import("mermaid").then(m => {
      mermaidModule = m;
      mermaidCurrentTheme = appTheme;
      m.default.initialize({ startOnLoad: false, ...mermaidThemeConfig(appTheme) });
      return m;
    });
  }
  return mermaidLoading;
}
