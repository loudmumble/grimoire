import { createElement as h } from "react";
import type { GrimoirePlugin } from "@/lib/plugins";
import { useStore } from "@/store";

function VimIndicator() {
  const vimMode = useStore((s) => s.vimMode);
  if (!vimMode) return null;
  return h("span", {
    style: {
      fontSize: 10,
      color: "var(--green)",
      padding: "0 6px",
      fontFamily: "monospace",
      fontWeight: 600,
      background: "rgba(166,227,161,0.1)",
      borderRadius: 3,
      border: "1px solid rgba(166,227,161,0.2)",
    },
  }, "VIM");
}

/**
 * Vim Mode plugin — toggles vimMode in the store.
 * GrimoireEditor reads vimMode and includes the vim ProseMirror plugin
 * when enabled. Remounting is handled via key={noteId + vimMode} in App.tsx.
 *
 * Full vim support is provided by @replit/codemirror-vim in VimEditor.tsx.
 */
export const vimModePlugin: GrimoirePlugin = {
  id: "vim-mode",
  name: "Vim Mode",
  version: "1.0.0",
  onLoad(api) {
    api.registerCommand(
      "toggle",
      "Toggle Vim Mode",
      () => useStore.getState().setVimMode(!useStore.getState().vimMode),
      "Ctrl+Shift+V"
    );
    api.registerStatusBarItem("indicator", () => h(VimIndicator));
  },
};
