import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@milkdown/prose/state";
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

/** Length of the "[!type] title" line at the start of a callout's first paragraph. */
function headerLength(paragraph: Node): number {
  let length = 0;
  let done = false;
  paragraph.forEach((child, offset) => {
    if (done) return;
    const nl = child.isText ? (child.text ?? "").indexOf("\n") : child.type.name === "hardbreak" ? 0 : -1;
    done = nl >= 0;
    length = done ? offset + nl : offset + child.nodeSize;
  });
  return length;
}

/** While the caret is on a callout's header line, show that line raw so it can be typed and edited. */
function revealActiveHeader(state: EditorState, decos: DecorationSet): DecorationSet {
  const { $from, $to } = state.selection;
  if ($from.depth < 2 || !$from.sameParent($to) || $from.index(-1) !== 0) return decos;
  if ($from.node(-1).type.name !== "blockquote" || $from.parentOffset > headerLength($from.parent)) return decos;
  const at = $from.before();
  const hidden = decos.find(at, at + $from.parent.nodeSize, (spec) => Boolean(spec.calloutHeader));
  return hidden.length ? decos.remove(hidden) : decos;
}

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
    const headerEnd = firstChildPos + 1 + headerLength(firstChild);

    // Insert title bar widget before the header paragraph
    decorations.push(
      Decoration.widget(
        firstChildPos,
        (view, getPos) => {
          const bar = document.createElement("div");
          bar.className = "grimoire-callout-title";
          bar.style.color = callout.color;
          bar.textContent = `${callout.emoji} ${title}`;
          bar.title = "Click to edit the callout type and title";
          // Clicking the title puts the caret on the raw "[!type] title" line,
          // which shows it (see decorations below).
          bar.addEventListener("mousedown", (e) => {
            if (e.button !== 0) return;
            const at = getPos();
            const header = at === undefined ? null : view.state.doc.nodeAt(at);
            if (at === undefined || !header) return;
            e.preventDefault();
            const end = at + 1 + headerLength(header);
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
            view.focus();
          });
          return bar;
        },
        { side: -1, calloutHeader: true, stopEvent: () => true }
      )
    );

    // Hide the raw "[!TYPE] ..." line. In the usual "> [!note] Title\n> body"
    // form the body is in the SAME paragraph, so hide only up to the line break;
    // hiding the paragraph made the whole body disappear.
    decorations.push(
      headerEnd >= firstChildPos + 1 + firstChild.content.size
        ? Decoration.node(firstChildPos, firstChildPos + firstChild.nodeSize, {
            class: "grimoire-callout-header-hidden",
          }, { calloutHeader: true })
        : Decoration.inline(firstChildPos + 1, headerEnd + 1, {
            class: "grimoire-callout-header-hidden",
          }, { calloutHeader: true })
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
            const decos = calloutsStateKey.getState(state)?.decos;
            return decos ? revealActiveHeader(state, decos) : DecorationSet.empty;
          },
        },
      })
  );
}
