import { createElement as h } from "react";
import type { GrimoirePlugin } from "@/lib/plugins";
import { useStore } from "@/store";

function VimIndicator() {
  const vimMode = useStore((s) => s.vimMode);
  if (!vimMode) return null;
  return h("button", {
    type: "button",
    title: "Vim Mode is active — click to return to normal editor",
    onClick: () => useStore.getState().setVimMode(false),
    style: {
      fontSize: 10,
      color: "var(--green)",
      padding: "0 6px",
      fontFamily: "monospace",
      fontWeight: 600,
      background: "rgba(166,227,161,0.1)",
      borderRadius: 3,
      border: "1px solid rgba(166,227,161,0.2)",
      cursor: "pointer",
    },
  }, "VIM ×");
}

/**
 * Vim Mode plugin — toggles vimMode in the store.
 * Intentionally has NO default keyboard shortcut so common shortcuts like
 * Ctrl+Shift+V (Paste as plain text) never accidentally switch the editor
 * into Vim Mode. Users can toggle Vim Mode via Settings > Editor or the
 * Command Palette.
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
    );
    api.registerStatusBarItem("indicator", () => h(VimIndicator));
  },
};
