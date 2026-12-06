/**
 * Milkdown ProseMirror plugin: Clipboard image paste handler.
 *
 * When the user pastes an image from the clipboard (e.g. screenshot),
 * this plugin intercepts the paste event, saves the image binary to the
 * vault's attachment folder via Electron IPC, and inserts a ![[filename]]
 * wikilink.
 *
 * IMPORTANT: DataTransferItem.getAsFile() returns null for clipboard-pasted
 * images (screenshots) in Chromium/Electron. navigator.clipboard.read() is
 * the reliable fallback — do NOT remove it.
 */
import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { invoke } from "@/lib/bridge";
import { useStore } from "@/store";
import {
  generateFilename,
  blobToBase64,
  extractImageBlob,
  hasImageType,
} from "./clipboardImageCore";

// Re-exported for VimEditor / SourceEditor which import it from this module.
export { extractImageBlob } from "./clipboardImageCore";

const CLIPBOARD_IMAGE_KEY = new PluginKey("grimoire-clipboard-image");

interface PluginRefs {
  vaultPath: { current: string | null };
  attachmentFolder: { current: string };
  activeNoteId?: { current: string };
}

function isOriginNoteStillActive(
  view: import("@milkdown/prose/view").EditorView,
  refs: PluginRefs,
  originNoteId: string | undefined,
): boolean {
  if (view.isDestroyed) return false;
  if (originNoteId !== undefined && refs.activeNoteId) {
    return refs.activeNoteId.current === originNoteId && originNoteId !== "";
  }
  return true;
}

function base64ToFile(base64: string, type: string): File {
  const binary = atob(base64);
  const arr = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) arr[i] = binary.charCodeAt(i);
  return new File([arr], generateFilename(), { type });
}

async function readClipboardImage(): Promise<File | null> {
  // Desktop (Electron): native main-process clipboard read. This is the actual
  // fix for the long-standing screenshot-paste bug — navigator.clipboard.read()
  // (below) needs the clipboard-read permission + document focus, which Electron
  // denies by default, so it silently failed. clipboard.readImage() has no such
  // requirement.
  try {
    const base64 = await invoke<string | null>("read_clipboard_image");
    if (base64) {
      const file = base64ToFile(base64, "image/png");
      if (file.size > 0) return file; // never save a 0-byte image
    }
  } catch {
    // IPC unavailable (e.g. mobile/Capacitor) — fall through to the browser API.
  }
  // Mobile / Capacitor secure context: the browser Clipboard API works there.
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imageType = item.types.find((t) => t.startsWith("image/"));
      if (imageType) {
        const blob = await item.getType(imageType);
        if (blob.size > 0) return new File([blob], generateFilename(), { type: imageType });
      }
    }
  } catch {
    // Clipboard API not available or permission denied
  }
  return null;
}

/**
 * Full clipboard-image extraction for the CodeMirror editors (Vim / Source).
 * Tries the synchronous DataTransfer paths first, then falls back to
 * navigator.clipboard.read() — which is the ONLY reliable path for Chromium
 * screenshots where getAsFile() returns null. The WYSIWYG plugin does the same
 * thing inline; Vim/Source must not skip the fallback or screenshot paste
 * silently does nothing.
 */
export async function extractClipboardImage(data: DataTransfer): Promise<File | null> {
  return extractImageBlob(data) ?? (await readClipboardImage());
}

export async function saveImageToVault(blob: File, vault: string): Promise<string> {
  const filename = generateFilename();
  const folder = useStore.getState().defaultAttachmentFolder || "attachments";
  const destRelative = `${folder}/${filename}`;
  const base64 = await blobToBase64(blob);
  const savedPath = await invoke<string>("write_binary_to_vault", {
    vault,
    destRelative,
    base64Data: base64,
  });
  return `![[${savedPath}]]`;
}

export async function handleImageFile(
  view: import("@milkdown/prose/view").EditorView,
  blob: File,
  refs: PluginRefs,
  originNoteId?: string,
) {
  const vault = refs.vaultPath.current;
  if (!vault) return;
  const boundNoteId = originNoteId ?? refs.activeNoteId?.current;
  try {
    const text = await saveImageToVault(blob, vault);
    if (!isOriginNoteStillActive(view, refs, boundNoteId)) return;
    const { dispatch } = view;
    const tr = view.state.tr.insertText(text, view.state.selection.from);
    dispatch(tr);
    view.focus();
  } catch (err) {
    console.error("Grimoire: Failed to save pasted image:", err);
  }
}

export function makeClipboardImagePlugin(refs: PluginRefs) {
  return $prose(
    () =>
      new Plugin({
        key: CLIPBOARD_IMAGE_KEY,
        props: {
          handlePaste(view, event) {
            const clipData = event.clipboardData;
            if (!clipData) return false;
            const originNoteId = refs.activeNoteId?.current;

            // Try DataTransferItemList first (Chromium), then files (WebKit/Linux fallback)
            let blob: File | null = null;

            if (clipData.items) {
              for (const item of clipData.items) {
                if (item.type.startsWith("image/")) {
                  blob = item.getAsFile();
                  break;
                }
              }
            }

            // WebKit on Linux (Tauri WebView) may only populate .files
            if (!blob && clipData.files) {
              for (const file of clipData.files) {
                if (file.type.startsWith("image/")) {
                  blob = file;
                  break;
                }
              }
            }

            // A 0-byte blob (e.g. getAsFile() under XWayland when the image is
            // really on the Wayland clipboard) must fall through to the native
            // read path, not get saved as an empty file.
            if (blob && blob.size === 0) blob = null;

            if (!blob) {
              const text = clipData.getData("text/plain") || "";
              const trimmed = text.trim();
              const imageExts = /\.(png|jpe?g|gif|svg|webp|bmp|ico|avif|tiff)$/i;
              if ((trimmed.startsWith("/") || trimmed.startsWith("~")) && imageExts.test(trimmed)) {
                const vault = refs.vaultPath.current;
                if (!vault) return false;
                event.preventDefault();
                const folder = useStore.getState().defaultAttachmentFolder || "attachments";
                const filename = trimmed.split("/").pop() || "pasted_image.png";
                const destRelative = `${folder}/${filename}`;
                invoke<string>("copy_file_to_vault", {
                  src: trimmed,
                  vault,
                  destRelative,
                }).then((savedPath) => {
                  if (savedPath && isOriginNoteStillActive(view, refs, originNoteId)) {
                    const wikilink = `![[${savedPath}]]`;
                    const tr = view.state.tr.insertText(wikilink, view.state.selection.from);
                    view.dispatch(tr);
                    view.focus();
                  }
                }).catch((err) => console.error("Grimoire: Failed to save pasted image:", err));
                return true;
              }

              // Try the native clipboard image when Chromium flags an image,
              // OR when the paste carries no text/HTML (a screenshot often
              // exposes only a bitmap with getAsFile()===null and no text). We
              // only intercept in those cases so normal text/HTML pastes are
              // never hijacked; readClipboardImage() returns null if there's no
              // image, in which case nothing is inserted.
              const html = clipData.getData("text/html");
              if (hasImageType(clipData) || (!trimmed && !html)) {
                event.preventDefault();
                readClipboardImage().then((file) => {
                  if (file) handleImageFile(view, file, refs, originNoteId);
                });
                return true;
              }

              return false;
            }

            const vault = refs.vaultPath.current;
            if (!vault) return false;

            event.preventDefault();

            const filename = generateFilename();
            const folder = refs.attachmentFolder.current || "attachments";
            const destRelative = `${folder}/${filename}`;

            // Save async, insert wikilink on success
            (async () => {
              try {
                const base64 = await blobToBase64(blob!);
                const savedPath = await invoke<string>("write_binary_to_vault", {
                  vault,
                  destRelative,
                  base64Data: base64,
                });

                if (!isOriginNoteStillActive(view, refs, originNoteId)) return;

                // Insert ![[path]] at cursor — use current view.state (may have changed during async)
                const text = `![[${savedPath}]]`;
                const tr = view.state.tr.insertText(text, view.state.selection.from);
                view.dispatch(tr);
                view.focus();
              } catch (err) {
                console.error("Failed to save pasted image:", err);
              }
            })();

            return true;
          },
        },
      })
  );
}
