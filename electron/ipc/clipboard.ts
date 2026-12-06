import { ipcMain, clipboard, nativeImage } from "electron";
import { execFile } from "child_process";

/**
 * Native clipboard image read for screenshot paste.
 *
 * Two layers, because `navigator.clipboard.read()` in the renderer needs the
 * clipboard-read permission + focus that Electron denies by default (it
 * silently failed — the original bug):
 *
 *  1. Electron main-process clipboard — works on X11 / macOS / Windows with no
 *     permission gate. Electron 44 rebuilt this module on the W3C Clipboard
 *     API: `clipboard.readImage()` is gone, so the image is read through the
 *     async `clipboard.read()` + `ClipboardItem.getType()`.
 *  2. Wayland fallback: under Wayland (Hyprland etc.) the image lives on the
 *     WAYLAND clipboard, and Electron running as an X11/XWayland client reads
 *     NO image. So when layer 1 finds nothing and we're on Wayland, shell out
 *     to `wl-paste` (wl-clipboard) to get the real bytes.
 *
 * Returns a base64 PNG, or null when the clipboard holds no image.
 */
export function registerClipboardHandlers() {
  ipcMain.handle("read_clipboard_image", async () => {
    const png = await electronClipboardPng();
    if (png && png.length > 0) return png.toString("base64");
    if (process.env.WAYLAND_DISPLAY) {
      const buf = await wlPasteImage();
      if (buf && buf.length > 0) return buf.toString("base64");
    }
    return null;
  });
}

// Read the first image on the Electron clipboard as PNG bytes. Prefers a PNG
// entry (what screenshot tools produce); any other image/* type is re-encoded
// to PNG so the IPC result stays a base64 PNG as before.
async function electronClipboardPng(): Promise<Buffer | null> {
  try {
    const items = await clipboard.read();
    for (const item of items) {
      const type = item.types.includes("image/png")
        ? "image/png"
        : item.types.find((t) => t.startsWith("image/"));
      if (!type) continue;
      const data = await item.getType(type);
      if (!(data instanceof Blob)) continue;
      const bytes = Buffer.from(await data.arrayBuffer());
      if (bytes.length === 0) continue;
      if (type === "image/png") return bytes;
      const img = nativeImage.createFromBuffer(bytes);
      if (img.isEmpty()) continue;
      const png = img.toPNG();
      if (png.length > 0) return png;
    }
  } catch (err) {
    console.warn("Clipboard image read failed:", err);
  }
  return null;
}

function run(cmd: string, args: string[]): Promise<Buffer | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      if (err) { resolve(null); return; }
      resolve(stdout as unknown as Buffer);
    }).on("error", () => resolve(null));
  });
}

// Read an image off the Wayland clipboard via wl-paste. Prefers PNG (what
// screenshot tools produce), else the first available image/* type.
async function wlPasteImage(): Promise<Buffer | null> {
  const png = await run("wl-paste", ["--type", "image/png", "--no-newline"]);
  if (png && png.length > 0) return png;

  const typesBuf = await run("wl-paste", ["--list-types"]);
  if (!typesBuf) return null;
  const imgType = typesBuf.toString("utf-8").split("\n").map((s) => s.trim()).find((t) => t.startsWith("image/"));
  if (!imgType) return null;
  const buf = await run("wl-paste", ["--type", imgType, "--no-newline"]);
  return buf && buf.length > 0 ? buf : null;
}
