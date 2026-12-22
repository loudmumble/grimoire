import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import fs from "fs";
import path from "path";
import type { Plugin } from "vite";

// Content-Security-Policy for the packaged app. Build-only: the dev server's
// React refresh preamble is an inline script, which this policy forbids.
//  - script: the app bundle (file:// in Electron, https://localhost on
//    Android) plus blob: for vault plugins, which load as blob modules.
//  - connect: any host, since the AI endpoint is user-configured.
//  - img/media: vault assets, data/blob URLs and remote images in notes.
//  - frame: only vault files (embedded PDFs); sanitize.ts enforces the same.
//  - object-src none, base-uri self: block plugin/base hijacks.
const CSP = [
  "default-src 'self' file:",
  "script-src 'self' file: blob: 'wasm-unsafe-eval'",
  "style-src 'self' file: 'unsafe-inline'",
  "img-src 'self' file: data: blob: grimoire-asset: https: http:",
  "media-src 'self' file: data: blob: grimoire-asset: https: http:",
  "font-src 'self' file: data: https:",
  "connect-src 'self' file: data: blob: grimoire-asset: https: http: ws: wss:",
  "frame-src 'self' grimoire-asset: grimoire-sandbox: blob:",
  "worker-src 'self' file: blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

function cspPlugin(): Plugin {
  return {
    name: "grimoire-csp",
    apply: "build",
    transformIndexHtml(html) {
      return html.replace(
        "<head>",
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
      );
    },
  };
}

// Ship Excalidraw's fonts, translations and vendor chunk with the app, so that
// drawings work offline; src/lib/loadExcalidraw.ts points the library at them.
function excalidrawAssetsPlugin(): Plugin {
  const dir = path.resolve(__dirname, "node_modules/@excalidraw/excalidraw/dist/excalidraw-assets");
  return {
    name: "grimoire-excalidraw-assets",
    apply: "build",
    generateBundle() {
      for (const rel of fs.readdirSync(dir, { recursive: true }).map(String)) {
        const file = path.join(dir, rel);
        if (!fs.statSync(file).isFile()) continue;
        this.emitFile({
          type: "asset",
          fileName: `excalidraw-assets/${rel.split(path.sep).join("/")}`,
          source: fs.readFileSync(file),
        });
      }
    },
  };
}

export default defineConfig(() => ({
  base: "./",
  plugins: [react(), cspPlugin(), excalidrawAssetsPlugin()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-rust/**"] },
  },
  envPrefix: ["VITE_"],
  build: {
    target: ["es2021", "chrome105", "safari14"],
    minify: "esbuild" as "esbuild",
    rollupOptions: {
      output: {
        manualChunks: {
          katex: ["katex"],
          codemirror: [
            "@codemirror/state",
            "@codemirror/view",
            "@codemirror/language",
            "@codemirror/commands",
            "@codemirror/search",
            "@codemirror/autocomplete",
            "@codemirror/lang-markdown",
            "@codemirror/language-data",
          ],
          react: ["react", "react-dom"],
          milkdown: [
            "@milkdown/core",
            "@milkdown/react",
            "@milkdown/utils",
            "@milkdown/prose",
            "@milkdown/preset-commonmark",
            "@milkdown/preset-gfm",
            "@milkdown/plugin-clipboard",
            "@milkdown/plugin-history",
            "@milkdown/plugin-listener",
            "@milkdown/plugin-trailing",
          ],
          "highlight-js": ["highlight.js/lib/core"],
          "marked-dom": ["marked", "dompurify"],
        },
      },
    },
  },
}));
