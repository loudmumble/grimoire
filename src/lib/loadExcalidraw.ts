/**
 * Load Excalidraw with its fonts, translations and vendor chunk served from the
 * app. By default it fetches them from unpkg.com, which fails offline and is
 * blocked by the packaged app's Content-Security-Policy. The build copies them
 * next to index.html (see excalidrawAssetsPlugin in vite.config.ts).
 */
export function loadExcalidraw(): Promise<typeof import("@excalidraw/excalidraw")> {
  if (import.meta.env.PROD) {
    (window as Window & { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = new URL("./", document.baseURI).href;
  }
  return import("@excalidraw/excalidraw");
}
