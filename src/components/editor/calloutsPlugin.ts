import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import type { Node } from "@milkdown/prose/model";

const CALLOUT_TYPES: Record<string, { color: string; emoji: string }> = {
  NOTE:     { color: "var(--blue)",     emoji: "📝" },
  INFO:     { color: "var(--blue)",     emoji: "ℹ️" },
  TIP:      { color: "var(--green)",    emoji: "💡" },
  SUCCESS:  { color: "var(--green)",    emoji: "✅" },
  QUESTION: { color: "var(--yellow)",   emoji: "❓" },
  WARNING:  { color: "var(--yellow)",   emoji: "⚠️" },
  CAUTION:  { color: "var(--yellow)",   emoji: "🔶" },
  DANGER:   { color: "var(--red)",      emoji: "🔥" },
  ERROR:    { color: "var(--red)",      emoji: "❌" },
  BUG:      { color: "var(--red)",      emoji: "🐛" },
  QUOTE:    { color: "var(--mauve)",    emoji: "💬" },
  ABSTRACT: { color: "var(--lavender)", emoji: "📋" },
  SUMMARY:  { color: "var(--lavender)", emoji: "📋" },
  EXAMPLE:  { color: "var(--peach)",    emoji: "📌" },
};

import { updateDecorationsIncrementally } from "./incrementalDecorations";

const CALLOUT_RE = /^\[!(\w+)\][ \t]*(.*)/;

function collectCallouts(doc: Node, from: number, to: number, decorations: Decoration[]): void {
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name !== "blockquote") return;
    const firstChild = node.firstChild;
    if (!firstChild || firstChild.type.name !== "paragraph") return;

    const firstText = firstChild.textContent;
    if (!firstText.startsWith("[!")) return;
    const match = CALLOUT_RE.exec(firstText);
    if (!match) return;

    const typeKey = match[1].toUpperCase();
    const callout = CALLOUT_TYPES[typeKey];
    if (!callout) return;

    const title = match[2] || (typeKey.charAt(0) + typeKey.slice(1).toLowerCase());

    // Style the blockquote wrapper
    decorations.push(
      Decoration.node(pos, pos + node.nodeSize, {
        class: `grimoire-callout grimoire-callout-${typeKey.toLowerCase()}`,
        style: `--callout-color: ${callout.color}`,
      })
    );

    const firstChildPos = pos + 1;

    // Insert title bar widget before the header paragraph
    decorations.push(
      Decoration.widget(
        firstChildPos,
        () => {
          const bar = document.createElement("div");
          bar.className = "grimoire-callout-title";
          bar.style.color = callout.color;
          bar.textContent = `${callout.emoji} ${title}`;
          return bar;
        },
        { side: -1 }
      )
    );

    // Hide the raw "[!TYPE] ..." paragraph
    decorations.push(
      Decoration.node(firstChildPos, firstChildPos + firstChild.nodeSize, {
        class: "grimoire-callout-header-hidden",
      })
    );
  });
}

function buildDecorations(doc: Node, enabled: boolean): DecorationSet {
  if (!enabled) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  collectCallouts(doc, 0, doc.content.size, decorations);
  return DecorationSet.create(doc, decorations);
}

const calloutsStateKey = new PluginKey<{ decos: DecorationSet; enabled: boolean }>("grimoire-callouts-state");

export function makeCalloutsPlugin(enabledRef: { current: boolean }) {
  return $prose(
    () =>
      new Plugin<{ decos: DecorationSet; enabled: boolean }>({
        key: calloutsStateKey,
        state: {
          init(_, state) {
            return { decos: buildDecorations(state.doc, enabledRef.current), enabled: enabledRef.current };
          },
          apply(tr, old) {
            const enabled = enabledRef.current;
            if (!tr.docChanged && old.enabled === enabled) return old;
            if (!enabled) return { decos: DecorationSet.empty, enabled: false };
            if (!old.enabled) return { decos: buildDecorations(tr.doc, true), enabled: true };
            return {
              decos: updateDecorationsIncrementally(tr, old.decos, collectCallouts),
              enabled: true,
            };
          },
        },
        props: {
          decorations(state) {
            return calloutsStateKey.getState(state)?.decos ?? DecorationSet.empty;
          },
        },
      })
  );
}
