/**
 * Line breaks inside table cells.
 *
 * A Markdown table row is one line, so a break in a cell has to be written as
 * `<br>`. The stock serializer dropped it, joining the two lines on save, and
 * the parser showed an existing `<br>` as literal text. Here `<br>` in a cell
 * becomes a real line break in Edit mode and goes back to disk as `<br>`.
 */
import { $remark } from "@milkdown/utils";
import { defaultHandlers, type Handle } from "mdast-util-to-markdown";
import { visit } from "unist-util-visit";
import type { Node as MdastNode, Parent as MdastParent } from "unist";

export const breakHandler: Handle = (node, parent, state, info) =>
  state.stack.includes("tableCell") ? "<br>" : defaultHandlers.break(node, parent, state, info);

export const remarkTableBreaksPlugin = $remark("remarkTableBreaks", () => () => (tree: MdastNode) => {
  visit(tree, "tableCell", (cell: MdastParent) => {
    visit(cell, "html", (node: MdastNode & { value?: string }, index: number | undefined, parent: MdastParent | undefined) => {
      if (parent && index !== undefined && /^<br\s*\/?>$/i.test(node.value ?? "")) {
        parent.children[index] = { type: "break" };
      }
    });
  });
});
