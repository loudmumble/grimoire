import { createElement as h } from "react";
import type { GrimoirePlugin } from "@/lib/plugins";
import { useStore } from "@/store";
import { useSettledNoteContent } from "@/lib/liveContent";

/** Status bar item that shows live word / char / reading-time stats. */
function WordCountItem() {
  // activeNoteId is legacy and never set by the tab system; the open note is
  // activeTabId. Text comes from the live content map (notes[].content is ""
  // for notes loaded from disk) (P1-1).
  const activeNoteId = useStore((s) => s.activeTabId ?? s.activeNoteId);
  const note = useStore((s) => s.notes.find((n) => n.id === activeNoteId));
  const content = useSettledNoteContent(activeNoteId, 300);

  if (!note) return null;

  const words = content ? content.trim().split(/\s+/).filter(Boolean).length : note.wordCount;
  const chars = content.length;
  const readingMins = Math.max(1, Math.round(words / 200));

  return h(
    "span",
    {
      style: {
        fontSize: 10,
        color: "var(--muted)",
        display: "flex",
        gap: 8,
        alignItems: "center",
        padding: "0 10px",
        fontFamily: "monospace",
      },
    },
    h("span", null, `${words}w`),
    h("span", { style: { color: "var(--overlay)" } }, "·"),
    h("span", null, `${chars}c`),
    h("span", { style: { color: "var(--overlay)" } }, "·"),
    h("span", null, `~${readingMins}m`)
  );
}

export const wordCountPlugin: GrimoirePlugin = {
  id: "word-count",
  name: "Word Count",
  version: "1.0.0",
  onLoad(api) {
    api.registerStatusBarItem("stats", () => h(WordCountItem));
  },
};
