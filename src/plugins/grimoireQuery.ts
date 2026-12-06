import type { GrimoirePlugin } from "@/lib/plugins";
import { useStore } from "@/store";
import { clearQueryCache } from "@/lib/query";

export const grimoireQueryPlugin: GrimoirePlugin = {
  id: "grimoire-query",
  name: "GrimoireQuery",
  version: "1.0.0",
  onLoad(api) {
    // Command: refresh all query blocks in the active note by clearing cache
    api.registerCommand(
      "grimoire-query:refresh-all",
      "GrimoireQuery: Refresh All Blocks",
      () => {
        clearQueryCache();
        // Briefly toggle preview to force QueryBlock remounts after cache clear
        const state = useStore.getState();
        if (state.showPreview) {
          state.setShowPreview(false);
          requestAnimationFrame(() => state.setShowPreview(true));
        }
      }
    );

    api.registerCommand(
      "grimoire-query:toggle-preview",
      "GrimoireQuery: Toggle Preview",
      () => {
        const { showPreview, setShowPreview } = useStore.getState();
        setShowPreview(!showPreview);
      },
      "Ctrl+Shift+P"
    );
  },
};
