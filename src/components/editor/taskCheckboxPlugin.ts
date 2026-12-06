import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import type { Node } from "@milkdown/prose/model";

/**
 * Renders an interactive checkbox for GFM task-list items in the WYSIWYG editor.
 *
 * Milkdown's preset-gfm marks a task list item as `<li data-item-type="task"
 * data-checked="true|false">` but renders NO checkbox element — the actual
 * checkbox normally comes from @milkdown/components (not installed here). Without
 * it, `- [ ] foo` parsed as a task item and the source markers disappeared, but
 * no box appeared next to the text.
 *
 * This plugin adds a widget decoration (a real `<input type="checkbox">`) at the
 * start of every task list item and toggles the item's `checked` attribute when
 * the box is clicked, so it both shows and works. The checkbox is a decoration
 * (not part of the document), so it never affects serialization or the cursor.
 */
import { updateDecorationsIncrementally } from "./incrementalDecorations";

const TASK_CHECKBOX_KEY = new PluginKey<DecorationSet>("grimoire-task-checkbox");
const POS_ATTR = "data-task-pos";

function collectTaskCheckboxes(doc: Node, from: number, to: number, decorations: Decoration[]): void {
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name !== "list_item") return;
    const checked: boolean | null = node.attrs.checked;
    if (checked == null) return; // ordinary (non-task) list item — no checkbox

    const itemPos = pos;
    const isChecked = checked === true;

    decorations.push(
      Decoration.widget(
        pos + 1, // just inside the list item, before its first child
        () => {
          const input = document.createElement("input");
          input.type = "checkbox";
          input.checked = isChecked;
          input.className = "grimoire-task-checkbox";
          input.contentEditable = "false";
          input.setAttribute(POS_ATTR, String(itemPos));
          return input;
        },
        {
          side: -1,
          // Re-create the widget when the item's checked state changes.
          key: `task-${itemPos}-${isChecked ? "1" : "0"}`,
          ignoreSelection: true,
        }
      )
    );
  });
}

function buildDecorations(doc: Node): DecorationSet {
  const decorations: Decoration[] = [];
  collectTaskCheckboxes(doc, 0, doc.content.size, decorations);
  return DecorationSet.create(doc, decorations);
}

export const taskCheckboxPlugin = $prose(
  () =>
    new Plugin<DecorationSet>({
      key: TASK_CHECKBOX_KEY,
      state: {
        init: (_config, state) => buildDecorations(state.doc),
        apply: (tr, value) =>
          tr.docChanged
            ? updateDecorationsIncrementally(tr, value, collectTaskCheckboxes)
            : value,
      },
      props: {
        decorations(state) {
          return TASK_CHECKBOX_KEY.getState(state);
        },
        handleDOMEvents: {
          // Toggle on mousedown so the click never reaches the editor (which
          // would move the cursor) and the box updates immediately.
          mousedown: (view, event) => {
            const target = event.target as HTMLElement | null;
            if (!target || !target.classList?.contains("grimoire-task-checkbox")) return false;
            event.preventDefault();
            // Resolve live position via posAtDOM so mapped decorations remain accurate
            // even after edits above this task item.
            let pos = -1;
            try {
              const li = target.closest("li");
              if (li) {
                const domPos = view.posAtDOM(li, 0);
                const $p = view.state.doc.resolve(domPos);
                for (let d = $p.depth; d >= 1; d--) {
                  if ($p.node(d).type.name === "list_item") {
                    pos = $p.before(d);
                    break;
                  }
                }
              }
            } catch {
              // fall back to attribute
            }
            if (pos < 0) {
              const posStr = target.getAttribute(POS_ATTR);
              if (posStr == null) return true;
              pos = Number.parseInt(posStr, 10);
              if (Number.isNaN(pos)) return true;
            }
            const node = view.state.doc.nodeAt(pos);
            if (!node || node.type.name !== "list_item" || node.attrs.checked == null) return true;
            view.dispatch(
              view.state.tr.setNodeMarkup(pos, undefined, {
                ...node.attrs,
                checked: !(node.attrs.checked === true),
              })
            );
            return true;
          },
        },
      },
    })
);
