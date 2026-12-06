/**
 * Pure clipboard-image helpers — NO Milkdown / ProseMirror / store imports.
 *
 * Split out of clipboardImagePlugin.ts so the extraction contract can be
 * unit-tested in vitest's node environment (the plugin module pulls in
 * @milkdown/* which cannot load there).
 *
 * REGRESSION-CRITICAL: extractImageBlob's three-tier lookup
 * (DataTransferItemList → files → text/html data-URL) is the desktop paste
 * path used by VimEditor and SourceEditor. The ProseMirror plugin adds a
 * navigator.clipboard.read() fallback ON TOP of this for Chromium
 * screenshots where getAsFile() returns null. Do not collapse these tiers.
 * Covered by clipboardImageCore.test.ts — keep it green.
 */

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function generateFilename(): string {
  const d = new Date();
  const ts = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  return `Pasted image ${ts}.png`;
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      // Strip the "data:image/png;base64," prefix
      const base64 = dataUrl.split(",")[1];
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export function extractImageBlob(data: DataTransfer): File | null {
  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      if (item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) return f;
      }
    }
  }
  if (data.files && data.files.length > 0) {
    for (let i = 0; i < data.files.length; i++) {
      const file = data.files[i];
      if (file.type.startsWith("image/")) return file;
    }
  }
  const html = data.getData("text/html");
  if (html) {
    const match = html.match(/<img [^>]*src=["'](data:image\/[^;]+;base64,[^"']+)["']/i);
    if (match) {
      const dataUrl = match[1];
      const [header, base64] = dataUrl.split(",");
      const type = header.split(":")[1].split(";")[0];
      const binary = atob(base64);
      const array = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) array[i] = binary.charCodeAt(i);
      return new File([array], "pasted_image_from_html.png", { type });
    }
  }
  return null;
}

export function hasImageType(data: DataTransfer): boolean {
  if (data.items) {
    for (let i = 0; i < data.items.length; i++) {
      if (data.items[i].type.startsWith("image/")) return true;
    }
  }
  return false;
}
