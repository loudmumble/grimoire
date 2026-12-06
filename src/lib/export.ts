import { invoke, save, getBridge } from "@/lib/bridge";
import { sanitizeHtml } from "@/lib/sanitize";
import { marked } from "marked";
import type { Note } from "@/store";

marked.setOptions({ breaks: true, gfm: true });

// Catppuccin Mocha palette inlined for self-contained exports
const CATPPUCCIN_CSS = `
  :root {
    --bg: #1e1e2e;
    --surface: #181825;
    --overlay: #313244;
    --text: #cdd6f4;
    --subtext: #a6adc8;
    --muted: #585b70;
    --lavender: #b4befe;
    --blue: #89b4fa;
    --sapphire: #74c7ec;
    --sky: #89dceb;
    --teal: #94e2d5;
    --green: #a6e3a1;
    --yellow: #f9e2af;
    --peach: #fab387;
    --maroon: #eba0ac;
    --red: #f38ba8;
    --mauve: #cba4f7;
    --pink: #f5c2e7;
    --flamingo: #f2cdcd;
    --rosewater: #f5e0dc;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: var(--bg);
    color: var(--text);
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 15px;
    line-height: 1.7;
    padding: 2rem;
  }
  .container { max-width: 760px; margin: 0 auto; }
  h1, h2, h3, h4, h5, h6 { color: var(--lavender); margin: 1.4em 0 0.5em; font-weight: 700; }
  h1 { font-size: 2em; color: var(--mauve); border-bottom: 1px solid var(--overlay); padding-bottom: 0.3em; }
  h2 { font-size: 1.5em; }
  h3 { font-size: 1.2em; color: var(--sapphire); }
  p { margin: 0.8em 0; }
  a { color: var(--blue); text-decoration: underline; }
  code { font-family: 'JetBrains Mono', 'Fira Code', monospace; font-size: 0.88em; background: var(--overlay); color: var(--peach); padding: 0.1em 0.4em; border-radius: 4px; }
  pre { background: var(--surface); border: 1px solid var(--overlay); border-radius: 8px; padding: 1rem; overflow-x: auto; margin: 1em 0; }
  pre code { background: none; padding: 0; }
  blockquote { border-left: 3px solid var(--mauve); padding-left: 1em; color: var(--subtext); margin: 1em 0; }
  ul, ol { padding-left: 1.5em; margin: 0.5em 0; }
  li { margin: 0.2em 0; }
  table { border-collapse: collapse; width: 100%; margin: 1em 0; }
  th { background: var(--overlay); color: var(--lavender); font-weight: 600; }
  td, th { border: 1px solid var(--overlay); padding: 0.5em 0.8em; text-align: left; }
  tr:nth-child(even) td { background: rgba(49,50,68,0.4); }
  hr { border: none; border-top: 1px solid var(--overlay); margin: 1.5em 0; }
  input[type="checkbox"] { margin-right: 0.4em; accent-color: var(--mauve); }
  .meta { font-size: 12px; color: var(--muted); margin-bottom: 1.5rem; }
  .tag { display: inline-block; font-size: 11px; background: rgba(203,166,247,0.15); color: var(--mauve); border-radius: 12px; padding: 1px 8px; margin-right: 4px; }
`;

function buildHtmlPage(note: Note, bodyHtml: string, extraCss: string = ""): string {
  const date = new Date(note.updatedAt).toLocaleString();
  const tagChips = note.tags.map(t => `<span class="tag">#${escapeHtml(t)}</span>`).join(" ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(note.title)}</title>
  <style>${CATPPUCCIN_CSS}\n${extraCss}</style>
</head>
<body>
  <div class="container">
    <div class="meta">
      <span>Last updated: ${date}</span>
      ${tagChips ? `&nbsp;·&nbsp; ${tagChips}` : ""}
    </div>
    ${bodyHtml}
  </div>
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const PRINT_CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 15px;
    line-height: 1.7;
    padding: 0;
    color: #222;
    background: white;
  }
  .container { max-width: 760px; margin: 0 auto; }
  h1, h2, h3, h4, h5, h6 { color: #111; margin: 1.4em 0 0.5em; font-weight: 700; }
  h1 { font-size: 2em; border-bottom: 1px solid #ddd; padding-bottom: 0.3em; }
  h2 { font-size: 1.5em; }
  h3 { font-size: 1.2em; }
  p { margin: 0.8em 0; }
  a { color: #0066cc; text-decoration: underline; }
  code { font-family: 'JetBrains Mono', 'Fira Code', monospace; font-size: 0.88em; background: #f0f0f0; color: #c25; padding: 0.1em 0.4em; border-radius: 4px; }
  pre { background: #f8f8f8; border: 1px solid #ddd; border-radius: 8px; padding: 1rem; overflow-x: auto; margin: 1em 0; }
  pre code { background: none; padding: 0; }
  blockquote { border-left: 3px solid #999; padding-left: 1em; color: #555; margin: 1em 0; }
  ul, ol { padding-left: 1.5em; margin: 0.5em 0; }
  li { margin: 0.2em 0; }
  table { border-collapse: collapse; width: 100%; margin: 1em 0; }
  th { background: #eee; font-weight: 600; }
  td, th { border: 1px solid #ccc; padding: 0.5em 0.8em; text-align: left; }
  hr { border: none; border-top: 1px solid #ddd; margin: 1.5em 0; }
  input[type="checkbox"] { margin-right: 0.4em; }
  .meta { font-size: 12px; color: #888; margin-bottom: 1.5rem; }
  .tag { display: inline-block; font-size: 11px; background: rgba(100,100,100,0.1); color: #555; border-radius: 12px; padding: 1px 8px; margin-right: 4px; }
`;

export function buildPdfHtml(note: Note, content: string, includeTitle: boolean, markdownHighlighting: boolean): string {
  const body = content.replace(/^---[\s\S]*?---\r?\n/, "");
  let bodyHtml = sanitizeHtml(marked.parse(body, { async: false }) as string);
  
  if (!bodyHtml || bodyHtml.trim() === "") {
    bodyHtml = `<p>Failed to parse markdown or content was empty. Raw content:</p><pre>${escapeHtml(body || content || "No content found")}</pre>`;
  }

  const date = new Date(note.updatedAt || Date.now()).toLocaleString();
  const tagChips = note.tags.map(t => `<span class="tag">#${escapeHtml(t)}</span>`).join(" ");
  const titleHeading = includeTitle ? `<h1>${escapeHtml(note.title)}</h1>\n` : "";
  const extraCss = markdownHighlighting ? `strong { color: #fab387; } em { color: #f9e2af; }` : ``;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: grimoire-asset: https: http:;" />
  <title>${escapeHtml(note.title)}</title>
  <style>${PRINT_CSS}\n${extraCss}</style>
</head>
<body>
  <div class="container">
    <div class="meta">
      <span>Last updated: ${date}</span>
      ${tagChips ? `&nbsp;&middot;&nbsp; ${tagChips}` : ""}
    </div>
    ${titleHeading}${bodyHtml}
  </div>
</body>
</html>`;
}

export async function exportNoteAsHtml(note: Note): Promise<void> {
  const body = note.content.replace(/^---[\s\S]*?---\r?\n/, "");
  const bodyHtml = sanitizeHtml(marked.parse(body, { async: false }) as string);
  const html = buildHtmlPage(note, bodyHtml);

  if (getBridge().isMobile) {
    // Mobile: write to a temp file and open the OS share sheet
    await invoke("export_pdf", { htmlContent: html });
    return;
  }

  const filePath = await save({
    title: "Export Note as HTML",
    defaultPath: note.title.replace(/[/\\:*?"<>|]/g, "-") + ".html",
    filters: [{ name: "HTML", extensions: ["html"] }],
  });
  if (!filePath) return;
  await invoke("write_absolute_file", { path: filePath, content: html });
}

export async function exportNoteAsMarkdown(note: Note): Promise<void> {
  if (getBridge().isMobile) {
    await invoke("export_markdown", {
      content: note.content,
      filename: note.title.replace(/[/\\:*?"<>|]/g, "-") + ".md",
    });
    return;
  }

  const filePath = await save({
    title: "Export Note as Markdown",
    defaultPath: note.title.replace(/[/\\:*?"<>|]/g, "-") + ".md",
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  if (!filePath) return;
  await invoke("write_absolute_file", { path: filePath, content: note.content });
}
