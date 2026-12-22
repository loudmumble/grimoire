import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey, TextSelection } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import type { Node as PmNode } from "@milkdown/prose/model";
import hljs from "@/lib/hljs";
// hljs colors are injected theme-aware via src/lib/hljsTheme.ts (App.tsx)
import { enrichHljs } from "@/lib/enrichHighlight";
import { getMermaid, getKatex } from "@/lib/lazyRender";
import { sanitizeHtml } from "@/lib/sanitize";
import { isHtmlFenceLanguage, createSandboxedHtmlIframe, type SandboxedIframeHandle } from "@/lib/htmlSandbox";
import { useStore } from "@/store";
import { CODE_LANG_CLASS, dissolveEmptyCodeBlock } from "./codeBlockKeys";

const CODE_BLOCK_KEY = new PluginKey<DecorationSet>("grimoire-codeblock");

let mermaidIdCounter = 0;

// ── Single-layer syntax highlighting via ProseMirror decorations ─────────────
// The code block is ONE editable text layer (contentDOM). We colour that real
// text by emitting inline decorations from hljs token ranges — NO transparent
// overlay, so selection / caret / Home-End / select-all are all native. This
// replaced the old two-stacked-<code> hack that drifted out of alignment.

interface RelToken {
  start: number;
  end: number;
  cls: string;
}

// PM nodes are immutable and reused across transactions while unchanged, so a
// WeakMap keyed on the node caches its (language+text)-derived tokens. Only an
// edited block misses the cache and re-runs hljs.
const tokenCache = new WeakMap<PmNode, RelToken[]>();

// Walk hljs's highlighted HTML, accumulating ancestor classes, and record a
// {start,end,class} range for every text run. Reading textContent decodes the
// HTML entities hljs emits (&lt; etc.), so offsets line up 1:1 with the raw
// source text — and therefore with ProseMirror character positions.
function parseHljsHtml(html: string): RelToken[] {
  const container = document.createElement("div");
  container.innerHTML = html;
  const toks: RelToken[] = [];
  let offset = 0;
  const walk = (parent: ChildNode, inherited: string) => {
    parent.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        const len = (child.textContent || "").length;
        if (inherited && len > 0) toks.push({ start: offset, end: offset + len, cls: inherited });
        offset += len;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        const cls = el.className
          ? inherited
            ? `${inherited} ${el.className}`
            : el.className
          : inherited;
        walk(el, cls);
      }
    });
  };
  walk(container, "");
  return toks;
}

function tokensForNode(node: PmNode): RelToken[] {
  const cached = tokenCache.get(node);
  if (cached) return cached;
  const text = node.textContent || "";
  const lang = (node.attrs.language || "").trim();
  let toks: RelToken[] = [];
  // No language → plain text (Obsidian behavior; auto-detect mis-colored prose).
  if (text && lang && hljs.getLanguage(lang)) {
    try {
      toks = parseHljsHtml(enrichHljs(hljs.highlight(text, { language: lang }).value));
    } catch {
      toks = [];
    }
  }
  tokenCache.set(node, toks);
  return toks;
}

function buildCodeDecorations(doc: PmNode): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "code_block") return true;
    const base = pos + 1; // first position inside the block's content
    for (const t of tokensForNode(node)) {
      decos.push(Decoration.inline(base + t.start, base + t.end, { class: t.cls }));
    }
    return false; // code blocks have no nested blocks
  });
  return DecorationSet.create(doc, decos);
}

export const editableCodeBlockPlugin = $prose(() =>
  new Plugin<DecorationSet>({
    key: CODE_BLOCK_KEY,
    // Syntax-highlight decorations live in plugin state so they only recompute
    // when the document changes (not on every selection move). Per-node caching
    // inside buildCodeDecorations keeps unedited blocks free.
    state: {
      init: (_config, instance) => buildCodeDecorations(instance.doc),
      apply: (tr, old) => (tr.docChanged ? buildCodeDecorations(tr.doc) : old),
    },
    props: {
      decorations(state) {
        return CODE_BLOCK_KEY.getState(state);
      },
      // Typing ``` on its own line at the END of a fence closes the block
      // (Obsidian behavior). Deliberately narrow — text input of the third
      // backtick only; deletion/newline keys stay with ProseMirror's default
      // keymap (a broader key handler here caused cursor jumping, 0cee5227).
      handleTextInput(view, from, _to, text) {
        if (text !== "`") return false;
        const { state } = view;
        const $from = state.doc.resolve(from);
        const parent = $from.parent;
        if (parent.type.name !== "code_block" && parent.type.spec.code !== true) return false;
        // Only when the cursor is at the very end of the block content.
        if ($from.parentOffset !== parent.content.size) return false;

        const textBefore = parent.textBetween(0, $from.parentOffset, "\n");
        const lastNl = textBefore.lastIndexOf("\n");
        const currentLine = textBefore.slice(lastNl + 1);
        // The two backticks already typed; this keystroke is the third.
        if (currentLine !== "``") return false;

        const afterFence = $from.after();
        // Remove "``" plus the newline that started the closing line.
        const deleteFrom = from - 2 - (lastNl >= 0 ? 1 : 0);
        let tr = state.tr.delete(deleteFrom, from);

        const mappedAfter = tr.mapping.map(afterFence);
        const nodeAfter = tr.doc.resolve(mappedAfter).nodeAfter;
        if (!nodeAfter || !nodeAfter.isTextblock) {
          const paragraph = state.schema.nodes.paragraph.create();
          tr = tr.insert(mappedAfter, paragraph);
        }
        tr = tr.setSelection(TextSelection.create(tr.doc, mappedAfter + 1)).scrollIntoView();
        view.dispatch(tr);
        return true;
      },
      // Triple-click inside a code block selects the CLICKED LINE, not the whole
      // block. A code block is one textblock with embedded "\n", so the browser's
      // default triple-click (select textblock) grabs every line — fixed here.
      handleTripleClick(view, pos) {
        const { state } = view;
        const $pos = state.doc.resolve(pos);
        const parent = $pos.parent;
        if (parent.type.name !== "code_block" && parent.type.spec.code !== true) return false;
        const blockStart = pos - $pos.parentOffset;
        const text = parent.textContent;
        const offset = $pos.parentOffset;
        const lineFrom = blockStart + text.slice(0, offset).lastIndexOf("\n") + 1;
        const afterNl = text.slice(offset).indexOf("\n");
        const lineTo = afterNl === -1 ? blockStart + parent.content.size : blockStart + offset + afterNl;
        view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, lineFrom, lineTo)));
        return true;
      },
      nodeViews: {
        // Schema node name is "code_block" (preset-commonmark). This was
        // previously keyed "fence", which never matched — the entire custom
        // nodeview (hljs layers, click-to-copy header) was dead code.
        code_block: (node, view, getPos) => {
          const dom = document.createElement("div");
          dom.className = "grimoire-custom-codeblock";

          const header = document.createElement("div");
          header.className = "grimoire-custom-codeblock-header";
          header.contentEditable = "false";

          const backticksStart = document.createElement("span");
          backticksStart.textContent = "```";
          header.appendChild(backticksStart);

          let savedLang = node.attrs.language || "";
          const langInput = document.createElement("input");
          langInput.type = "text";
          langInput.className = CODE_LANG_CLASS;
          langInput.value = savedLang;
          langInput.placeholder = "language";
          langInput.title = "Change language";
          langInput.setAttribute("aria-label", "Code block language");
          langInput.setAttribute("autocapitalize", "off");
          langInput.setAttribute("autocomplete", "off");
          langInput.setAttribute("spellcheck", "false");

          function syncInputSize() {
            langInput.size = Math.max(4, (langInput.value || langInput.placeholder).length + 1);
          }
          syncInputSize();

          // Keystrokes here are kept from ProseMirror by stopEvent below, not
          // by stopPropagation, so app shortcuts such as Ctrl+S still work.
          const commitLang = () => {
            // Only the first word names the language; a backtick would end the fence line.
            const newLang = (langInput.value.trim().split(/\s+/)[0] ?? "").replace(/`/g, "");
            if (langInput.value !== newLang) langInput.value = newLang;
            syncInputSize();
            if (newLang === savedLang) return;
            const pos = getPos();
            if (pos === undefined) return;
            savedLang = newLang;
            view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...currentNode.attrs, language: newLang }));
          };
          const caretToCode = () => {
            const pos = getPos();
            if (pos === undefined) return;
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1)));
            view.focus();
          };
          langInput.addEventListener("keydown", (e) => {
            // 229: some browsers end the composition before the Enter that confirms it.
            if (e.isComposing || e.keyCode === 229) return;
            if (e.ctrlKey || e.metaKey) {
              // Saving takes the language as typed; copy, select all and so on
              // leave it a draft that Escape can still cancel.
              if (e.key.toLowerCase() === "s") commitLang();
              return;
            }
            if (e.key === "Enter" || e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) {
              e.preventDefault();
              commitLang();
              caretToCode();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              langInput.value = savedLang;
              syncInputSize();
              caretToCode();
            } else if (e.key === "Backspace" && langInput.value === "") {
              // Nothing left to delete on the fence line: an empty block goes
              // away, a block with code in it is left alone.
              e.preventDefault();
              const pos = getPos();
              if (pos !== undefined) dissolveEmptyCodeBlock(view, pos);
            }
          });
          langInput.addEventListener("input", syncInputSize);
          langInput.addEventListener("blur", commitLang);
          // The ``` and the empty part of the header are part of the fence line too.
          header.addEventListener("mousedown", (e) => {
            if (e.button !== 0 || (e.target !== header && e.target !== backticksStart)) return;
            e.preventDefault();
            langInput.focus();
          });

          const COPY_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
          const CHECK_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 12 9 17 20 6"></polyline></svg>';

          let htmlPreviewEnabled = true;
          const htmlToggleBtn = document.createElement("button");
          htmlToggleBtn.type = "button";
          htmlToggleBtn.className = "grimoire-codeblock-copy";
          htmlToggleBtn.style.fontSize = "11px";
          htmlToggleBtn.style.padding = "1px 6px";
          htmlToggleBtn.style.marginLeft = "auto";
          htmlToggleBtn.style.marginRight = "4px";
          htmlToggleBtn.style.display = "none";
          htmlToggleBtn.title = "Toggle sandboxed HTML preview";
          htmlToggleBtn.textContent = "Hide preview";
          htmlToggleBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            htmlPreviewEnabled = !htmlPreviewEnabled;
            htmlToggleBtn.textContent = htmlPreviewEnabled ? "Hide preview" : "Preview";
            void renderPreviewNow();
          });

          const copyBtn = document.createElement("button");
          copyBtn.className = "grimoire-codeblock-copy";
          copyBtn.title = "Copy code";
          copyBtn.innerHTML = COPY_ICON;
          copyBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            try {
              await navigator.clipboard.writeText(currentText);
              copyBtn.innerHTML = CHECK_ICON;
              setTimeout(() => { copyBtn.innerHTML = COPY_ICON; }, 1500);
            } catch {
              console.warn("codeBlockPlugin: clipboard write failed");
            }
          });

          header.appendChild(langInput);
          header.appendChild(htmlToggleBtn);
          header.appendChild(copyBtn);

          const pre = document.createElement("pre");
          pre.className = "codeblock-highlight-wrapper";

          // Single editable layer. The real text lives here and is coloured by
          // the plugin's syntax-highlight decorations (see buildCodeDecorations).
          // `hljs` class supplies the theme's base text colour/background.
          const contentDOM = document.createElement("code");
          contentDOM.className = "hljs codeblock-editable";
          // Code is never prose — kill the mobile keyboard's autocorrect,
          // autocapitalize and spellcheck so it stops mangling identifiers.
          contentDOM.setAttribute("spellcheck", "false");
          contentDOM.setAttribute("autocorrect", "off");
          contentDOM.setAttribute("autocapitalize", "off");
          contentDOM.setAttribute("autocomplete", "off");

          pre.appendChild(contentDOM);

          const footer = document.createElement("div");
          footer.className = "grimoire-custom-codeblock-footer";
          footer.contentEditable = "false";
          footer.textContent = "```";

          // Live preview below the code for mermaid diagrams, latex, and
          // sandboxed HTML blocks (Edit-mode parity with reading mode) —
          // updates as the user types, keeps the last good render on parse errors.
          const previewHost = document.createElement("div");
          previewHost.className = "grimoire-codeblock-preview";
          previewHost.contentEditable = "false";
          previewHost.style.display = "none";

          dom.appendChild(header);
          dom.appendChild(pre);
          dom.appendChild(footer);
          dom.appendChild(previewHost);

          let previewToken = 0;
          let previewTimer: ReturnType<typeof setTimeout> | null = null;
          let htmlIframeHandle: SandboxedIframeHandle | null = null;

          function destroyHtmlIframe() {
            if (htmlIframeHandle) {
              htmlIframeHandle.destroy();
              htmlIframeHandle = null;
            }
          }

          async function renderPreviewNow() {
            const token = ++previewToken;
            const lang = (langInput.value || "").trim().toLowerCase();
            const code = currentText.trim();
            const isHtml = isHtmlFenceLanguage(lang);
            htmlToggleBtn.style.display = isHtml ? "inline-flex" : "none";

            if (isHtml) {
              if (!code || !htmlPreviewEnabled) {
                destroyHtmlIframe();
                previewHost.innerHTML = "";
                previewHost.style.display = "none";
                return;
              }
              if (!htmlIframeHandle) {
                previewHost.innerHTML = "";
                htmlIframeHandle = createSandboxedHtmlIframe(code, {
                  minHeight: 60,
                  maxHeight: 1000,
                  title: "Sandboxed HTML block preview",
                });
                previewHost.appendChild(htmlIframeHandle.iframe);
              } else {
                htmlIframeHandle.update(code);
              }
              previewHost.style.display = "block";
              return;
            }

            destroyHtmlIframe();
            if ((lang !== "mermaid" && lang !== "latex") || !code) {
              previewHost.innerHTML = "";
              previewHost.style.display = "none";
              return;
            }
            try {
              if (lang === "latex") {
                const k = await getKatex();
                if (token !== previewToken) return;
                previewHost.innerHTML = k.default.renderToString(code, {
                  displayMode: true,
                  throwOnError: false,
                });
              } else {
                const theme = useStore.getState().theme;
                const m = await getMermaid(theme);
                const { svg } = await m.default.render(`grimoire-mmd-${++mermaidIdCounter}`, code);
                if (token !== previewToken) return;
                previewHost.innerHTML = sanitizeHtml(svg);
              }
              previewHost.style.display = "block";
            } catch (err) {
              // Mid-typing parse errors are expected — keep the last good
              // render instead of flashing error states.
              console.debug("codeBlockPlugin: preview render skipped:", err);
            }
          }

          function scheduleMermaid() {
            if (previewTimer) clearTimeout(previewTimer);
            previewTimer = setTimeout(renderPreviewNow, 400);
          }

          // Source of truth is the ProseMirror node's text. currentText feeds
          // the copy button and the mermaid/latex/html preview; syntax colouring is
          // handled entirely by plugin decorations, not by this nodeview.
          let currentNode = node;
          let currentText = node.textContent || "";

          scheduleMermaid();
          contentDOM.addEventListener("input", () => {
            currentText = contentDOM.textContent || "";
            scheduleMermaid();
          });

          return {
            dom, contentDOM,
            // Header controls are ordinary inputs/buttons: ProseMirror must not
            // handle their typing, clicks, clipboard or drag events.
            stopEvent: (event) => header.contains(event.target as Node | null),
            // We mutate our own DOM outside contentDOM (async mermaid/KaTeX/HTML
            // preview, "Copied!" label). Without this, ProseMirror's
            // MutationObserver treats those as foreign edits and recreates the
            // nodeview — the async preview then re-fires on the fresh instance,
            // looping forever with a perpetually empty host. Decoration spans
            // INSIDE contentDOM are PM-managed, so they're not ignored here.
            ignoreMutation: (mutation) => {
              if (mutation.type === "selection") return false;
              return !contentDOM.contains(mutation.target);
            },
            update: (updatedNode) => {
              if (updatedNode.type.name !== "code_block") return false;
              currentNode = updatedNode;
              const lang = updatedNode.attrs.language || "";
              // While the field is being typed in, only an outside change to the
              // language (undo, another note in this view) replaces its text.
              if (lang !== savedLang || document.activeElement !== langInput) {
                savedLang = lang;
                langInput.value = lang;
                syncInputSize();
              }
              currentText = updatedNode.textContent || "";
              scheduleMermaid();
              return true;
            },
            destroy: () => {
              if (previewTimer) clearTimeout(previewTimer);
              previewToken++;
              destroyHtmlIframe();
            },
          };
        },
      },
    },
  })
);
