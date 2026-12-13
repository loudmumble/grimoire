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
