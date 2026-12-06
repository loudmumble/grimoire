import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import type { Selection } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import type { Node } from "@milkdown/prose/model";

import { updateDecorationsIncrementally } from "./incrementalDecorations";

const HIGHLIGHT_RE = /==([\s\S]*?)==/g;

const HIGHLIGHT_KEY = new PluginKey<DecorationSet>("grimoire-highlight");

function collectHighlights(
  doc: Node,
  rangeFrom: number,
  rangeTo: number,
  selection: Selection,
  decorations: Decoration[],
): void {
  const selFrom = selection.from;
  const selTo = selection.to;

  doc.nodesBetween(rangeFrom, rangeTo, (node, pos) => {
    if (node.type.name === "code_block" || node.type.name === "code_inline") return false;
    if (!node.isText || !node.text || !node.text.includes("==")) return;

    HIGHLIGHT_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = HIGHLIGHT_RE.exec(node.text)) !== null) {
      const from = pos + match.index;
      const to = from + match[0].length;
      const cursorInside = selTo >= from && selFrom <= to;

      if (cursorInside || match[0].length <= 4) {
        decorations.push(
          Decoration.inline(from, to, {
            nodeName: "mark",
            class: "grimoire-highlight",
          })
        );
      } else {
        decorations.push(
          Decoration.inline(from, from + 2, { class: "grimoire-highlight-marker" }),
          Decoration.inline(from + 2, to - 2, {
            nodeName: "mark",
            class: "grimoire-highlight",
          }),
          Decoration.inline(to - 2, to, { class: "grimoire-highlight-marker" })
        );
      }
    }
  });
}

/**
 * Renders ==text== with a <mark>. The == markers are hidden (font-size: 0,
 * Obsidian live-preview behavior) unless the cursor/selection touches the
 * highlight, in which case they're shown so the syntax stays editable.
 */
function buildDecorations(doc: Node, selection: Selection): DecorationSet {
  const decorations: Decoration[] = [];
  collectHighlights(doc, 0, doc.content.size, selection, decorations);
  return DecorationSet.create(doc, decorations);
}

export const highlightPlugin = $prose(
  () =>
    new Plugin<DecorationSet>({
      key: HIGHLIGHT_KEY,
      state: {
        init(_, state) {
          return buildDecorations(state.doc, state.selection);
        },
        apply(tr, old, oldState, newState) {
          if (!tr.docChanged && !tr.selectionSet) return old;

          // Selection-only move: if the document has no highlight decorations
          // at all, or neither the old nor new selection touches any highlight
          // decoration, skip work completely (O(1) on arrow-key navigation!).
          if (!tr.docChanged) {
            if (old === DecorationSet.empty) return old;
            const oldHit = old.find(oldState.selection.from, oldState.selection.to);
            const newHit = old.find(newState.selection.from, newState.selection.to);
            if (oldHit.length === 0 && newHit.length === 0) return old;
            // Only re-decorate the enclosing top-level blocks of old & new selection
            let next = old;
            const ranges: Array<{ from: number; to: number }> = [];
            for (const sel of [oldState.selection, newState.selection]) {
              const $f = tr.doc.resolve(sel.from);
              const $t = tr.doc.resolve(sel.to);
              ranges.push({
                from: $f.depth >= 1 ? $f.before(1) : 0,
                to: $t.depth >= 1 ? $t.after(1) : tr.doc.content.size,
              });
            }
            const added: Decoration[] = [];
            for (const r of ranges) {
              const stale = next.find(r.from, r.to);
              if (stale.length > 0) next = next.remove(stale);
              collectHighlights(tr.doc, r.from, r.to, newState.selection, added);
            }
            return added.length > 0 ? next.add(tr.doc, added) : next;
          }

          return updateDecorationsIncrementally(tr, old, (doc, from, to, out) => {
            collectHighlights(doc, from, to, newState.selection, out);
          });
        },
      },
      props: {
        decorations(state) {
          return HIGHLIGHT_KEY.getState(state) ?? DecorationSet.empty;
        },
      },
    })
);
