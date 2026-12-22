import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import type { Node } from "@milkdown/prose/model";
import { convertFileSrc } from "@/lib/bridge";
import { useStore } from "@/store";
import { decodeLinkPath } from "@/lib/vaultLinks";

// Matches ![[filename.ext]] or ![[filename.ext|alt/width]] — media embeds
const IMAGE_EXTS = "png|jpe?g|gif|svg|webp|bmp|ico|avif|tiff?";
const VIDEO_EXTS = "mp4|mkv|avi|mov|webm|flv";
const AUDIO_EXTS = "mp3|wav|ogg|flac|aac|m4a|wma";
const DOC_EXTS = "pdf";
const ALL_MEDIA_RE = new RegExp(
  `!\\[\\[([^\\]\\n|]+\\.(${IMAGE_EXTS}|${VIDEO_EXTS}|${AUDIO_EXTS}|${DOC_EXTS}))(?:\\|[^\\]]*)?\\]\\]`,
  "gi"
);

const IMAGE_SET = new Set(IMAGE_EXTS.replace(/\?/g, "").split("|").concat(["jpeg", "tif"]));
const VIDEO_SET = new Set(VIDEO_EXTS.split("|"));
const AUDIO_SET = new Set(AUDIO_EXTS.split("|"));
const DOC_SET = new Set(DOC_EXTS.split("|"));

/** Returns true when src is an absolute URL (http/https/data/blob/asset). */
function isAbsoluteUrl(src: string): boolean {
  return /^(?:https?|data|blob|asset):/i.test(src);
}

function getMediaType(ext: string): "image" | "video" | "audio" | "pdf" | null {
  const e = ext.toLowerCase();
  if (IMAGE_SET.has(e)) return "image";
  if (VIDEO_SET.has(e)) return "video";
  if (AUDIO_SET.has(e)) return "audio";
  if (DOC_SET.has(e)) return "pdf";
  return null;
}

// Matches ![[file.excalidraw]] and ![[drawing-123]] (with optional subfolder path)
// Also matches [[file.excalidraw]] (excluding ![[...]] embeds to avoid duplicate cards)
const EXCALIDRAW_EMBED_RE = /!\[\[([^\]\n|]+?\.excalidraw|(?:[^\]\n/]+\/)?drawing-\d+)(?:\|[^\]]*)?\]\]/gi;
const EXCALIDRAW_WIKILINK_RE = /(?<!!)\[\[([^\]\n|]+\.excalidraw)(?:\|[^\]]*)?\]\]/gi;

function resolveExcalidrawNoteId(filename: string): string {
  const lower = filename.toLowerCase();
  const stem = lower.replace(/\.excalidraw$/, "");
  const notes = useStore.getState().notes;
  const match = notes.find((n) => {
    const p = n.path.toLowerCase();
    const base = p.split("/").pop() ?? p;
    return p === lower || base === lower || n.title.toLowerCase() === stem;
  });
  return match ? match.id : filename;
}

const MEDIA_KEY = new PluginKey<DecorationSet>("grimoire-media-embeds");

interface MediaPluginRefs {
  vaultPath: { current: string | null };
  autoplay?: { current: boolean };
  noteFolder?: { current: string };
}

function buildDecorations(doc: Node, refs: MediaPluginRefs): DecorationSet {
  const vaultPath = refs.vaultPath.current;
  if (!vaultPath) return DecorationSet.empty;
  const autoplay = refs.autoplay?.current ?? false;

  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name === "code_block") return false;
    // ── 1. Wikilink embeds  ![[file.ext]] ─────────────────────────
    if (node.isText && node.text) {
      if (node.marks.some((m) => m.type.name === "inlineCode" || m.type.name === "code")) return;
      ALL_MEDIA_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = ALL_MEDIA_RE.exec(node.text)) !== null) {
        const from = pos + match.index;
        const to = from + match[0].length;
        const filename = match[1].trim();
        const ext = filename.split(".").pop() ?? "";
        const mediaType = getMediaType(ext);
        if (!mediaType) continue;

        const absPath = `${vaultPath}/${filename}`;
        const src = convertFileSrc(absPath);

        decorations.push(
          Decoration.widget(
            from,
            () => {
              if (mediaType === "image") {
                const img = document.createElement("img");
                img.src = src;
                img.alt = filename;
                img.className = "grimoire-image-embed";
                img.setAttribute("data-embed", filename);
                img.loading = "lazy";
                img.contentEditable = "false";
                img.draggable = false;

                img.onerror = () => {
                  const retryCount = parseInt(img.dataset.retry || "0");
                  const folder = useStore.getState().defaultAttachmentFolder;
                  const searchNoteDir = useStore.getState().searchNoteDirForImages;
                  const noteFolder = refs.noteFolder?.current ?? "";
                  const fallbacks: string[] = [];
                  if (folder) fallbacks.push(folder);
                  fallbacks.push("attachments", "Attachments");
                  if (searchNoteDir && noteFolder) {
                    fallbacks.push(noteFolder, `${noteFolder}/images`, `${noteFolder}/img`);
                  }
                  
                  const basename = filename.split("/").pop() ?? filename;
                  if (retryCount < fallbacks.length) {
                    img.dataset.retry = (retryCount + 1).toString();
                    img.src = convertFileSrc(`${vaultPath}/${fallbacks[retryCount]}/${basename}`);
                  }
                };

                let startX = 0, startW = 0, startH = 0;
                const onMove = (e: MouseEvent) => {
                  e.preventDefault();
                  const dx = e.clientX - startX;
                  const newW = Math.max(80, startW + dx);
                  const ratio = startH / startW;
                  img.style.width = newW + "px";
                  img.style.height = (newW * ratio) + "px";
                };
                const onUp = () => {
                  document.removeEventListener("mousemove", onMove);
                  document.removeEventListener("mouseup", onUp);
                };
                img.addEventListener("mousedown", (e) => {
                  if (e.offsetX > img.offsetWidth - 16 && e.offsetY > img.offsetHeight - 16) {
                    e.preventDefault();
                    e.stopPropagation();
                    startX = e.clientX;
                    startW = img.offsetWidth;
                    startH = img.offsetHeight;
                    document.addEventListener("mousemove", onMove);
                    document.addEventListener("mouseup", onUp);
                  }
                });

                return img;
              } else if (mediaType === "video") {
                const video = document.createElement("video");
                video.controls = true;
                if (autoplay) video.autoplay = true;
                video.style.maxWidth = "100%";
                video.style.borderRadius = "6px";
                video.style.margin = "0.8em 0";
                video.style.display = "block";
                const source = document.createElement("source");
                source.src = src;
                video.appendChild(source);
                return video;
              } else if (mediaType === "audio") {
                const audio = document.createElement("audio");
                audio.controls = true;
                if (autoplay) audio.autoplay = true;
                audio.style.width = "100%";
                audio.style.margin = "0.6em 0";
                audio.style.display = "block";
                const source = document.createElement("source");
                source.src = src;
                audio.appendChild(source);
                return audio;
              } else {
                // PDF
                const iframe = document.createElement("iframe");
                iframe.src = src;
                iframe.style.width = "100%";
                iframe.style.height = "600px";
                iframe.style.border = "1px solid var(--overlay)";
                iframe.style.borderRadius = "6px";
                iframe.style.margin = "0.8em 0";
                iframe.style.display = "block";
                iframe.style.background = "var(--surface)";
                iframe.setAttribute("data-embed", filename);
                return iframe;
              }
            },
            { side: -1 }
          )
        );

        decorations.push(
          Decoration.inline(from, to, {
            nodeName: "span",
            style: "display: none",
          })
        );
      }

      // ── 1b. Excalidraw embeds  ![[drawing-xxx]] and ![[drawing-xxx.excalidraw]] ─
      EXCALIDRAW_EMBED_RE.lastIndex = 0;
      let exMatch: RegExpExecArray | null;
      while ((exMatch = EXCALIDRAW_EMBED_RE.exec(node.text)) !== null) {
        const from = pos + exMatch.index;
        const to = from + exMatch[0].length;
        const filename = exMatch[1].endsWith(".excalidraw") ? exMatch[1] : `${exMatch[1]}.excalidraw`;
        const displayName = exMatch[1].replace(/\.excalidraw$/, "");

        decorations.push(
          Decoration.widget(from, () => {
            const card = document.createElement("div");
            card.className = "grimoire-excalidraw-card";
            card.contentEditable = "false";
            card.setAttribute("data-embed", filename);
            Object.assign(card.style, {
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "4px 10px",
              margin: "0.4em 0",
              background: "var(--surface, #f5f5f5)",
              border: "1px solid var(--border, #ddd)",
              borderRadius: "6px",
              cursor: "pointer",
              fontSize: "0.9em",
              color: "var(--text, #333)",
              verticalAlign: "middle",
            });
            const icon = document.createElement("span");
            icon.textContent = "✏️";
            icon.style.fontSize = "1em";
            card.appendChild(icon);
            const label = document.createElement("span");
            label.textContent = displayName;
            card.appendChild(label);
            card.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              useStore.getState().openNoteRespectingSetting(resolveExcalidrawNoteId(filename));
            });
            return card;
          }, { side: -1 })
        );

        decorations.push(
          Decoration.inline(from, to, {
            nodeName: "span",
            style: "display: none",
          })
        );
      }

      EXCALIDRAW_WIKILINK_RE.lastIndex = 0;
      while ((exMatch = EXCALIDRAW_WIKILINK_RE.exec(node.text)) !== null) {
        const from = pos + exMatch.index;
        const to = from + exMatch[0].length;
        const filename = exMatch[1];

        decorations.push(
          Decoration.widget(from, () => {
            const card = document.createElement("div");
            card.className = "grimoire-excalidraw-card";
            card.contentEditable = "false";
            card.setAttribute("data-embed", filename);
            Object.assign(card.style, {
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "4px 10px",
              margin: "0.4em 0",
              background: "var(--surface, #f5f5f5)",
              border: "1px solid var(--border, #ddd)",
              borderRadius: "6px",
              cursor: "pointer",
              fontSize: "0.9em",
              color: "var(--text, #333)",
              verticalAlign: "middle",
            });
            const icon = document.createElement("span");
            icon.textContent = "✏️";
            icon.style.fontSize = "1em";
            card.appendChild(icon);
            const label = document.createElement("span");
            label.textContent = filename.replace(/\.excalidraw$/, "");
            card.appendChild(label);
            card.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              useStore.getState().openNoteRespectingSetting(resolveExcalidrawNoteId(filename));
            });
            return card;
          }, { side: -1 })
        );

        decorations.push(
          Decoration.inline(from, to, {
            nodeName: "span",
            style: "display: none",
          })
        );
      }
    }

    // ── 2. Standard ProseMirror image nodes  ![alt](relative-path) ─────────
    // Milkdown/commonmark maps standard markdown images to image nodes.
    // Their src is the raw path from the markdown — rewrite relative ones.
    if (node.type.name === "image") {
      const attrSrc: string = (node.attrs as Record<string, string>).src ?? "";
      const rawSrc = isAbsoluteUrl(attrSrc) ? attrSrc : decodeLinkPath(attrSrc);
      if (rawSrc && !isAbsoluteUrl(rawSrc)) {
        const resolved = convertFileSrc(`${vaultPath}/${rawSrc}`);
        // Use a node decoration to swap the rendered src attribute
        decorations.push(
          Decoration.node(pos, pos + node.nodeSize, {
            "data-src-resolved": resolved,
          })
        );
        // Also inject a real DOM mutation via widget so Electron actually loads the image
        decorations.push(
          Decoration.widget(pos, () => {
            const img = document.createElement("img");
            img.src = resolved;
            img.alt = (node.attrs as Record<string, string>).alt ?? "";
            img.className = "grimoire-image-embed";
            img.loading = "lazy";
            img.style.maxWidth = "100%";
            img.style.display = "block";
            img.style.margin = "0.6em 0";

            img.onerror = () => {
              const retryCount = parseInt(img.dataset.retry || "0");
              const folder = useStore.getState().defaultAttachmentFolder;
              const searchNoteDir = useStore.getState().searchNoteDirForImages;
              const noteFolder = refs.noteFolder?.current ?? "";
              const fallbacks: string[] = [];
              if (folder) fallbacks.push(folder);
              fallbacks.push("attachments", "Attachments");
              if (searchNoteDir && noteFolder) {
                fallbacks.push(noteFolder, `${noteFolder}/images`, `${noteFolder}/img`);
              }
              
              if (retryCount < fallbacks.length) {
                img.dataset.retry = (retryCount + 1).toString();
                const basename = rawSrc.split("/").pop() ?? rawSrc;
                img.src = convertFileSrc(`${vaultPath}/${fallbacks[retryCount]}/${basename}`);
              }
            };

            return img;
          }, { side: -1 })
        );
      }
    }
  });

  return DecorationSet.create(doc, decorations);
}

/**
 * Creates a Milkdown plugin that renders ![[media.ext]] embeds as inline
 * images, video players, or audio players.
 */
export function makeImageEmbedPlugin(vaultPathRef: { current: string | null }, autoplayRef?: { current: boolean }, noteFolderRef?: { current: string }) {
  const refs: MediaPluginRefs = { vaultPath: vaultPathRef, autoplay: autoplayRef, noteFolder: noteFolderRef };
  return $prose(
    () =>
      new Plugin<DecorationSet>({
        key: MEDIA_KEY,
        state: {
          init(_, state) {
            return buildDecorations(state.doc, refs);
          },
          apply(tr, old) {
            return tr.docChanged
              ? buildDecorations(tr.doc, refs)
              : old;
          },
        },
        props: {
          decorations(state) {
            return MEDIA_KEY.getState(state) ?? DecorationSet.empty;
          },
        },
      })
  );
}
