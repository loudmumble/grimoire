/**
 * `grimoire://` Custom URI Protocol Parser & Security Validator.
 *
 * Supported actions:
 *   - `grimoire://open?file=Projects/roadmap.md&line=42` (or `&page=3` for PDFs)
 *   - `grimoire://daily?append=-%20Buy%20milk`
 *   - `grimoire://new?title=Meeting&content=...&folder=Inbox`
 *
 * Security invariants:
 *   - Strictly requires `grimoire:` scheme.
 *   - Rejects path traversal (`..`), absolute paths, and null bytes in `file` / `folder`.
 *   - Caps `append` / `content` payload length (100 KiB) to prevent abuse.
 */

export type GrimoireUriAction =
  | {
      action: "open";
      vault?: string;
      file: string;
      line?: number;
      page?: number;
    }
  | {
      action: "daily";
      vault?: string;
      append?: string;
    }
  | {
      action: "new";
      vault?: string;
      title: string;
      content?: string;
      folder?: string;
    };

const MAX_TEXT_LEN = 100_000;

function sanitizeRelativePath(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/\\/g, "/");
  if (!cleaned || cleaned.includes("\0") || cleaned.startsWith("/") || /^[a-zA-Z]:/.test(cleaned)) {
    return null;
  }
  const segs = cleaned.split("/");
  if (segs.some((s) => s === ".." || s === ".")) return null;
  return segs.filter(Boolean).join("/");
}

/**
 * Parse and validate a `grimoire://` URI string. Returns `null` if invalid or unsafe.
 */
export function parseGrimoireUri(rawUrl: string): GrimoireUriAction | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol.toLowerCase() !== "grimoire:") return null;

  const action = (parsed.hostname || parsed.pathname.replace(/^\/+/, "")).toLowerCase();
  const params = parsed.searchParams;
  const vault = params.get("vault")?.trim() || undefined;

  if (action === "open") {
    const file = sanitizeRelativePath(params.get("file"));
    if (!file) return null;
    const lineRaw = params.get("line");
    const pageRaw = params.get("page");
    const line = lineRaw && /^\d+$/.test(lineRaw) ? Math.max(1, parseInt(lineRaw, 10)) : undefined;
    const page = pageRaw && /^\d+$/.test(pageRaw) ? Math.max(1, parseInt(pageRaw, 10)) : undefined;
    return { action: "open", vault, file, line, page };
  }

  if (action === "daily") {
    const append = params.get("append")?.slice(0, MAX_TEXT_LEN) || undefined;
    return { action: "daily", vault, append };
  }

  if (action === "new") {
    const title = (params.get("title") || "").trim().replace(/[/\\:*?"<>|\0]/g, "-").slice(0, 140);
    if (!title) return null;
    const content = params.get("content")?.slice(0, MAX_TEXT_LEN) || undefined;
    const folderParam = params.get("folder");
    let folder: string | undefined;
    if (folderParam) {
      const safeFolder = sanitizeRelativePath(folderParam);
      if (!safeFolder) return null;
      folder = safeFolder;
    }
    return { action: "new", vault, title, content, folder };
  }

  return null;
}

/** Extract the first `grimoire://...` URI argument from an argv array, if any. */
export function findGrimoireUriInArgv(argv: string[]): string | null {
  for (const arg of argv) {
    if (typeof arg === "string" && arg.toLowerCase().startsWith("grimoire://")) {
      return arg;
    }
  }
  return null;
}
