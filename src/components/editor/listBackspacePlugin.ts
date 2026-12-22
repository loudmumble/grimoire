import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey, TextSelection } from "@milkdown/prose/state";
import { liftListItem } from "@milkdown/prose/schema-list";

const LIST_BACKSPACE_KEY = new PluginKey("grimoire-list-backspace");

/**
 * Fixes Backspace/Delete on list items when the cursor is at position 0
 * inside a paragraph within a list_item. Milkdown's built-in liftFirstListItem
 * incorrectly checks $from.node(-1) (the deepest node = paragraph) against
 * the listItem type, which never matches, so Backspace does nothing.
 */
export const listBackspacePlugin = $prose(
  () =>
    new Plugin({
      key: LIST_BACKSPACE_KEY,
      props: {
        handleKeyDown(view, event) {
          if (event.key !== "Backspace") return false;
          if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;

          const { state, dispatch } = view;
          const { selection } = state;

          if (!(selection instanceof TextSelection)) return false;
          if (!selection.empty || selection.$from.parentOffset !== 0) return false;

          const $from = selection.$from;
          for (let d = $from.depth; d >= 0; d--) {
            const node = $from.node(d);
            if (node.type.spec.group === "list_item" || node.type.name === "list_item") {
              // Only at the start of the item itself. In a later paragraph of
              // the item, Backspace joins it to the one above; lifting here
              // pulled the whole item out of the list.
              if ($from.pos !== $from.start(d) + ($from.depth - d)) return false;
              return liftListItem(node.type)(state, dispatch);
            }
          }

          return false;
        },
      },
    })
);
