const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "avif", "tiff"]);

export function isImageFile(filename: string): boolean {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTS.has(ext);
}

export function isHtmlFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

/**
 * Returns true if the file is rendered by a dedicated custom viewer
 * (Excalidraw, JSON Canvas, PDF, HTML, or Image) rather than the Markdown editor.
 */
export function isCustomViewerFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith(".excalidraw") ||
    lower.endsWith(".canvas") ||
    lower.endsWith(".pdf") ||
    isHtmlFile(filePath) ||
    isImageFile(filePath)
  );
}

/** Text-editable extensions that Grimoire can open natively in the editor. */
const EDITABLE_EXTENSIONS = new Set([
  "md", "txt", "markdown", "mdown", "mkdn", "mdwn", "org", "rst",
  "adoc", "asciidoc", "tex", "wiki", "mediawiki", "textile",
  "html", "htm", "xml", "json", "yaml", "yml", "toml", "ini", "cfg",
  "csv", "tsv", "log", "sh", "bash", "zsh", "fish", "py", "rb", "rs",
  "js", "ts", "jsx", "tsx", "css", "scss", "less", "go", "c", "cpp",
  "h", "hpp", "java", "kt", "swift", "r", "lua", "pl", "pm",
  "sql", "graphql", "proto", "excalidraw",
]);

const MARKDOWN_EXTS = new Set(["md", "markdown", "mdown", "mkdn", "mdwn"]);

/**
 * True for notes. Every other text file (code, JSON, CSV, plain text) must be
 * edited as raw text: read as Markdown and written back, it loses its
 * indentation and gains escapes.
 */
export function isMarkdownFile(path: string): boolean {
  return MARKDOWN_EXTS.has(path.split(".").pop()?.toLowerCase() ?? "");
}

/** True if Grimoire has an editor or viewer for this file; anything else goes to the default app. */
export function opensInGrimoire(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const basename = path.split("/").pop()?.toLowerCase() ?? "";
  return EDITABLE_EXTENSIONS.has(ext) || isCustomViewerFile(path) || basename === "makefile" || basename === "dockerfile" || !basename.includes(".");
}

/**
 * Computes the destination vault path when renaming a note/file to `newTitle`,
 * preserving its original file extension (e.g. `.excalidraw`, `.canvas`, `.pdf`,
 * `.png`, `.md`) instead of clobbering non-markdown files with `.md`.
 */
export function buildRenamedPath(currentPath: string, newTitle: string): string {
  const lastSlash = currentPath.lastIndexOf("/");
  const dir = lastSlash >= 0 ? currentPath.slice(0, lastSlash + 1) : "";
  const filename = lastSlash >= 0 ? currentPath.slice(lastSlash + 1) : currentPath;
  const lastDot = filename.lastIndexOf(".");
  const ext = lastDot > 0 ? filename.slice(lastDot) : ".md";
  const cleanTitle = newTitle
    .replace(/[/\\]/g, "-")
    .replace(/[<>:"|?*]/g, "")
    .trim();
  const safeTitle = cleanTitle || "Untitled";
  if (ext && safeTitle.toLowerCase().endsWith(ext.toLowerCase())) {
    return `${dir}${safeTitle}`;
  }
  return `${dir}${safeTitle}${ext}`;
}

/** What to tell the user when the default app can't be started for `path`. */
export function openInDefaultAppFailed(path: string): string {
  return `Couldn't open "${path}". The file may be missing, have no default app, or be a type Grimoire doesn't launch.`;
}
