import { $inputRule } from "@milkdown/utils";
import { InputRule } from "@milkdown/prose/inputrules";
import { TextSelection } from "@milkdown/prose/state";
import { hrSchema } from "@milkdown/preset-commonmark";

/**
 * `---`, `***` or `___` then Enter or space makes a horizontal rule and puts
 * the caret on the line below. The stock rule fired on the third dash and left
 * the new rule selected, so the next key typed replaced it.
 */
export const horizontalRuleInputRule = $inputRule((ctx) =>
  new InputRule(/^(?:---|___|\*\*\*)[\s\n]$/, (state, _match, start, end) => {
    const $start = state.doc.resolve(start);
    if ($start.parent.type.name !== "paragraph") return null;
    if (end < $start.end()) return null; // text after the caret would be lost
    const from = $start.before();
    const hr = hrSchema.type(ctx).create();
    if (!$start.node(-1).canReplaceWith($start.index(-1), $start.index(-1), hr.type)) return null;
    const tr = state.tr.replaceWith(from, $start.after(), [hr, state.schema.nodes.paragraph.create()]);
    return tr.setSelection(TextSelection.create(tr.doc, from + hr.nodeSize + 1)).scrollIntoView();
  }));
