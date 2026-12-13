import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import type { Node } from "@milkdown/prose/model";

import { updateDecorationsIncrementally } from "./incrementalDecorations";

// Matches [[Any Title]] (excluding ![[embeds]]) and not across newlines
const WIKILINK_RE = /(?<!!)\[\[([^\]\n]+)\]\]/g;

const wikilinkKey = new PluginKey<DecorationSet>("grimoire-wikilinks");

function collectWikilinks(doc: Node, from: number, to: number, decorations: Decoration[]): void {
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === "code_block") return false;
    if (!node.isText || !node.text || !node.text.includes("[[")) return;
    if (node.marks.some((m) => m.type.name === "inlineCode" || m.type.name === "code")) return;

    WIKILINK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = WIKILINK_RE.exec(node.text)) !== null) {
      const mFrom = pos + match.index;
      const mTo = mFrom + match[0].length;
      const raw = match[1].trim();
      const target = raw.split("|")[0].split("#")[0].trim();
      decorations.push(
        Decoration.inline(mFrom, mTo, {
          nodeName: "span",
          class: "grimoire-wikilink",
          "data-target": target,
          "data-raw-target": raw,
        })
      );
    }
  });
}

function buildDecorations(doc: Node): DecorationSet {
  const decorations: Decoration[] = [];
  collectWikilinks(doc, 0, doc.content.size, decorations);
  return DecorationSet.create(doc, decorations);
}

// $prose wraps a ProseMirror Plugin as a MilkdownPlugin
export const wikilinkPlugin = $prose(
  () =>
    new Plugin<DecorationSet>({
      key: wikilinkKey,
      state: {
        init(_, state) {
          return buildDecorations(state.doc);
        },
        apply(tr, old) {
          if (!tr.docChanged) return old;
          const hasMarkStep = tr.steps.some((step) => {
            const st = (step.toJSON() as { stepType?: string }).stepType;
            return st === "addMark" || st === "removeMark";
          });
          return hasMarkStep
            ? buildDecorations(tr.doc)
            : updateDecorationsIncrementally(tr, old, collectWikilinks);
        },
      },
      props: {
        decorations(state) {
          return wikilinkKey.getState(state) ?? DecorationSet.empty;
        },
      },
    })
);
