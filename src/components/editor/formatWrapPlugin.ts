import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { TextSelection } from "@milkdown/prose/state";

const FORMAT_WRAP_KEY = new PluginKey("grimoire-format-wrap");

/**
 * Formatting shortcuts for a non-empty selection.
 *
 * Mark keys (apply real ProseMirror marks, visible immediately):
 *   * / _   → cycle none → emphasis → strong → none
 *   ~       → toggle strike_through (GFM)
 *   backtick → toggle inlineCode (any selection); fences via ``` input rule
 *
 * Literal keys (insert markdown syntax, rendered by decoration plugins):
 *   = twice → ==text==  (highlight — two presses, Obsidian convention)
 *   %       → %%text%%  (comment)
 *   $       → $text$    (inline math)
 */
const LITERAL_WRAPS: Record<string, string> = {
  "%": "%%",
  "$": "$",
};

// Double-tap = tracking: first = preserves selection, second = wraps with ==.
// Obsidian convention — highlight requires typing == deliberately, not a single key.
let equalPressCount = 0;
let lastEqualSelKey = "";

export const formatWrapPlugin = $prose(
  () =>
    new Plugin({
      key: FORMAT_WRAP_KEY,
      props: {
        handleKeyDown(view, event) {
          const { state } = view;
          const { from, to } = state.selection;

          if (from === to) return false;
          if (state.selection.$from.parent.type.name === "code_block") return false;

          const key = event.key;

          if (event.ctrlKey || event.metaKey || event.altKey) return false;

          // ── Emphasis/strong cycle on * and _ ──
          if ((key === "*" || key === "_") && state.schema.marks.emphasis && state.schema.marks.strong) {
            event.preventDefault();
            const em = state.schema.marks.emphasis;
            const strong = state.schema.marks.strong;
            const hasEm = state.doc.rangeHasMark(from, to, em);
            const hasStrong = state.doc.rangeHasMark(from, to, strong);
            let tr = state.tr;
            if (hasStrong) {
              tr = tr.removeMark(from, to, strong).removeMark(from, to, em);
            } else if (hasEm) {
              tr = tr.removeMark(from, to, em).addMark(from, to, strong.create());
            } else {
              tr = tr.addMark(from, to, em.create());
            }
            tr.setSelection(TextSelection.create(tr.doc, from, to));
            view.dispatch(tr);
            return true;
          }

          // ── Strikethrough on ~ ──
          if (key === "~" && state.schema.marks.strike_through) {
            event.preventDefault();
            const strike = state.schema.marks.strike_through;
            const hasMark = state.doc.rangeHasMark(from, to, strike);
            const tr = hasMark
              ? state.tr.removeMark(from, to, strike)
              : state.tr.addMark(from, to, strike.create());
            tr.setSelection(TextSelection.create(tr.doc, from, to));
            view.dispatch(tr);
            return true;
          }

          // ── Inline code / fenced block on backtick (Obsidian parity) ──
          if (key === "`") {
            event.preventDefault();
            const $from = state.doc.resolve(from);
            const $to = state.doc.resolve(to);
            const codeBlockType = state.schema.nodes.code_block;

            // Selection spanning more than one block → wrap the whole thing in
            // ONE fenced code block. Applying the inlineCode MARK across block
            // boundaries (the old behavior) shattered into a separate code span
            // per line, which is what the user kept hitting on big selections.
            if (!$from.sameParent($to) && codeBlockType) {
              const text = state.doc.textBetween(from, to, "\n");
              const block = codeBlockType.create(
                { language: "" },
                text ? state.schema.text(text) : undefined,
              );
              let tr = state.tr.replaceRangeWith(from, to, block);
              // Cursor inside the new block, whole code text selected. The
              // replace may have swallowed whole paragraphs, so look for the
              // block instead of assuming it sits at `from`.
              let start = -1;
              tr.doc.nodesBetween(Math.max(0, $from.before(1) - 1), tr.doc.content.size, (n, pos) => {
                if (start < 0 && n.type === codeBlockType && n.textContent === text) start = pos + 1;
                return start < 0;
              });
              if (start < 0) return true;
              tr = tr.setSelection(
                TextSelection.create(tr.doc, start, start + text.length),
              ).scrollIntoView();
              view.dispatch(tr);
              return true;
            }

            // Single-block selection → toggle the inlineCode mark.
            const codeMark = state.schema.marks.inlineCode;
            if (!codeMark) return false;
            const hasMark = state.doc.rangeHasMark(from, to, codeMark);
            const tr = hasMark
              ? state.tr.removeMark(from, to, codeMark.create())
              : state.tr.addMark(from, to, codeMark.create());
            tr.setSelection(TextSelection.create(tr.doc, from, to));
            view.dispatch(tr);
            return true;
          }

          // ── Highlight on == (requires two = presses, like Obsidian) ──
          if (key === "=") {
            event.preventDefault();
            const selKey = `${from}:${to}`;
            if (selKey === lastEqualSelKey) {
              equalPressCount++;
            } else {
              equalPressCount = 1;
              lastEqualSelKey = selKey;
            }
            if (equalPressCount >= 2) {
              equalPressCount = 0;
              lastEqualSelKey = "";
              const selected = state.doc.textBetween(from, to, "\n");
              const tr = state.tr.insertText(`==${selected}==`, from, to);
              tr.setSelection(TextSelection.create(tr.doc, from + 2, from + 2 + selected.length));
              view.dispatch(tr);
            }
            // First press: return true (prevents browser from replacing selection)
            // but dispatch nothing — selection is preserved as-is.
            return true;
          }

          // ── Literal wraps (comment / math) ──
          if (LITERAL_WRAPS[key]) {
            event.preventDefault();
            const selected = state.doc.textBetween(from, to, "\n");

            const marker = LITERAL_WRAPS[key];
            const wrapped = marker + selected + marker;
            const tr = state.tr.insertText(wrapped, from, to);
            const newFrom = from + marker.length;
            const newTo = newFrom + selected.length;
            tr.setSelection(TextSelection.create(tr.doc, newFrom, newTo));
            view.dispatch(tr);
            return true;
          }

          return false;
        },
        handleDOMEvents: {
          blur() {
            equalPressCount = 0;
            lastEqualSelKey = "";
            return false;
          },
        },
      },
    })
);
