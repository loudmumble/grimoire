/**
 * LaTeX math support for Edit mode, adapted from Crepe's latex feature
 * (same Milkdown version) with lazy KaTeX loading.
 *
 * WHY remark-math instead of decorations: Milkdown's CommonMark parser
 * consumes backslash escapes inside $…$ / $$…$$ at parse time (`\,` → `,`,
 * lossy) and escapes specials on serialize (`_` → `\_`). Any Edit-mode visit
 * of a math note corrupted its LaTeX on auto-save. remark-math turns math
 * into dedicated AST nodes whose content is kept VERBATIM through the
 * parse → serialize round-trip.
 *
 *   $inline$            → math_inline atom node, KaTeX-rendered
 *   $$single-line$$     → math_inline with display attr (preserves $$ form)
 *   $$ … $$ (block)     → code_block language "latex" in the editor,
 *                         serialized back to $$ … $$ on disk
 *
 * Double-click a rendered inline expression to convert it back to editable
 * source; retyping the closing $ re-creates the node.
 */
import { $remark, $nodeSchema, $inputRule, $prose } from "@milkdown/utils";
import { nodeRule } from "@milkdown/prose";
import { textblockTypeInputRule } from "@milkdown/prose/inputrules";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { codeBlockSchema } from "@milkdown/preset-commonmark";
import remarkMath from "remark-math";
import { visit } from "unist-util-visit";
import type { Node as MdastNode, Parent as MdastParent } from "unist";
import { getKatex } from "@/lib/lazyRender";
import { appPrompt } from "@/components/ui/AppDialog";

export const remarkMathPlugin = $remark("remarkMath", () => remarkMath);

// remark-math has no guard against "$202 text $100" (currency amounts used as
// delimiters). After remark-math parses, any inlineMath node whose value
// starts with a digit is almost certainly a dollar amount, not LaTeX — revert
// it to the original literal text so it renders as plain prose.
function noCurrencyMath() {
  return (tree: MdastNode) => {
    visit(tree, "inlineMath", (node: MathMdastNode, index: number | undefined, parent: MdastParent | undefined) => {
      if (!parent || index === undefined) return;
      if (/^\d/.test(node.value)) {
        parent.children.splice(index, 1, {
          type: "text",
          value: `$${node.value}$`,
        } as MdastNode);
      }
    });
  };
}
export const remarkMathCurrencyFixPlugin = $remark("remarkMathCurrencyFix", () => noCurrencyMath);

interface MathMdastNode extends MdastNode {
  value: string;
}

/** Convert remark-math `math` blocks into latex code blocks for the editor. */
function visitMathBlock(ast: MdastNode) {
  return visit(ast, "math", (node: MathMdastNode, index: number | undefined, parent: MdastParent | undefined) => {
    if (!parent || index === undefined) return;
    parent.children.splice(index, 1, {
      type: "code",
      lang: "latex",
      value: node.value,
    } as MdastNode);
  });
}

export const remarkMathBlockPlugin = $remark("remarkMathBlock", () => () => visitMathBlock);

/**
 * Serialize latex code blocks back to $$ … $$ (remark-math `math` nodes), and
 * keep everything after the language on a fence's opening line
 * (```js {1,3} title="x"), which the stock schema drops on save.
 */
export const blockLatexSchema = codeBlockSchema.extendSchema((prev) => {
  return (ctx) => {
    const baseSchema = prev(ctx);
    return {
      ...baseSchema,
      attrs: { ...baseSchema.attrs, meta: { default: null } },
      parseMarkdown: {
        match: baseSchema.parseMarkdown.match,
        runner: (state, node, type) => {
          state.openNode(type, { language: (node.lang as string | null) ?? "", meta: (node.meta as string | null) ?? null });
          if (node.value) state.addText(node.value as string);
          state.closeNode();
        },
      },
      toMarkdown: {
        match: baseSchema.toMarkdown.match,
        runner: (state, node) => {
          const language: string = node.attrs.language ?? "";
          if (language.toLowerCase() === "latex") {
            state.addNode("math", undefined, node.content.firstChild?.text || "");
          } else {
            state.addNode("code", undefined, node.content.firstChild?.text || "", {
              lang: language,
              meta: language ? node.attrs.meta : null,
            });
          }
        },
      },
    };
  };
});

const MATH_INLINE_ID = "math_inline";

/**
 * remark-math parses single-line $$x$$ as inlineMath too (math flow requires
 * the fences on their own lines). Detect the $$ form via the mdast span
 * length: span − value.length === 4 → double dollars. Preserved via the
 * `display` attr so the source round-trips byte-identically.
 */
function isDisplayInlineMath(node: MdastNode & { value?: string }): boolean {
  const pos = (node as { position?: { start: { offset?: number }; end: { offset?: number } } }).position;
  const start = pos?.start?.offset;
  const end = pos?.end?.offset;
  const value = (node as { value?: string }).value ?? "";
  if (typeof start !== "number" || typeof end !== "number") return false;
  return end - start - value.length >= 4;
}

export const mathInlineSchema = $nodeSchema(MATH_INLINE_ID, () => ({
  group: "inline",
  inline: true,
  draggable: true,
  atom: true,
  attrs: {
    value: { default: "" },
    display: { default: false },
  },
  parseDOM: [
    {
      tag: `span[data-type="${MATH_INLINE_ID}"]`,
      getAttrs: (dom: HTMLElement) => ({
        value: dom.dataset.value ?? "",
        display: dom.dataset.display === "true",
      }),
    },
  ],
  toDOM: (node) => {
    const value: string = node.attrs.value;
    const display: boolean = node.attrs.display;
    const dom = document.createElement("span");
    dom.dataset.type = MATH_INLINE_ID;
    dom.dataset.value = value;
    dom.dataset.display = String(display);
    dom.className = display ? "grimoire-math-inline grimoire-math-display" : "grimoire-math-inline";
    dom.title = "Double-click to edit";
    // KaTeX loads lazily — show the raw source until it's ready.
    dom.textContent = display ? `$$${value}$$` : `$${value}$`;
    getKatex().then((k) => {
      try {
        k.default.render(value, dom, { throwOnError: false, displayMode: display });
      } catch (err) {
        console.warn("latexPlugin: KaTeX render failed:", err);
      }
    });
    return dom;
  },
  parseMarkdown: {
    match: (node) => node.type === "inlineMath",
    runner: (state, node, type) => {
      state.addNode(type, {
        value: (node as unknown as MathMdastNode).value,
        display: isDisplayInlineMath(node as unknown as MdastNode),
      });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === MATH_INLINE_ID,
    runner: (state, node) => {
      if (node.attrs.display) {
        // mdast-util-math would demote $$x$$ to $x$ — emit raw via an html
        // node to preserve the display form verbatim.
        state.addNode("html", undefined, `$$${node.attrs.value}$$`);
      } else {
        state.addNode("inlineMath", undefined, node.attrs.value);
      }
    },
  },
}));

/** Typing $…$ creates an inline math node. Content must not start with a
 *  digit (currency: $5, $10) or whitespace (flanking check). */
export const mathInlineInputRule = $inputRule((ctx) =>
  nodeRule(/\$(?!\d)([^$\s](?:[^$]*[^$\s])?)\$$/, mathInlineSchema.type(ctx), {
    getAttr: (match) => ({ value: match[1] ?? "", display: false }),
  })
);

/** Typing $$ then space/newline starts a latex block. */
export const mathBlockInputRule = $inputRule((ctx) =>
  textblockTypeInputRule(/^\$\$[\s\n]$/, codeBlockSchema.type(ctx), () => ({
    language: "latex",
  }))
);

const MATH_EDIT_KEY = new PluginKey("grimoire-math-edit");

/**
 * Double-click a rendered expression to edit its LaTeX. Edits the node's
 * value attr directly — converting to raw text would expose the LaTeX to the
 * serializer's escaping (`\,` → `,`), the exact corruption this plugin
 * exists to prevent.
 */
export const mathEditPlugin = $prose(
  () =>
    new Plugin({
      key: MATH_EDIT_KEY,
      props: {
        handleDoubleClickOn(view, _pos, node, nodePos) {
          if (node.type.name !== MATH_INLINE_ID) return false;
          const current: string = node.attrs.value;
          // In-app dialog instead of window.prompt: Electron (and WebKitGTK)
          // suppress native prompt(), which silently broke double-click math
          // editing on the desktop. appPrompt is async, so apply the edit when
          // it resolves — the modal blocks the editor meanwhile, so nodePos
          // stays valid.
          void appPrompt("Edit LaTeX:", current).then((edited) => {
            if (edited === null || edited === current) return;
            if (edited.trim() === "") {
              view.dispatch(view.state.tr.delete(nodePos, nodePos + node.nodeSize));
            } else {
              view.dispatch(
                view.state.tr.setNodeMarkup(nodePos, undefined, { ...node.attrs, value: edited })
              );
            }
            view.focus();
          });
          return true;
        },
      },
    })
);

/**
 * ```lang then space/Enter starts a code block. The stock rule only accepts
 * lowercase letters, so ```c++, ```C#, ```python3 and ```objective-c did
 * nothing. GrimoireEditor filters the stock rule out.
 */
export const codeFenceInputRule = $inputRule((ctx) =>
  textblockTypeInputRule(/^```([^\s`]*)[\s\n]$/, codeBlockSchema.type(ctx), (match) => ({
    language: match[1] ?? "",
  }))
);

export const latexPlugins = [
  codeFenceInputRule,
  remarkMathPlugin,
  remarkMathCurrencyFixPlugin,
  remarkMathBlockPlugin,
  blockLatexSchema,
  mathInlineSchema,
  mathInlineInputRule,
  mathBlockInputRule,
  mathEditPlugin,
].flat();
