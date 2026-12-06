import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey, TextSelection } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import type { Note } from "@/store";

// ─── Tooltip DOM ──────────────────────────────────────────────────────────────
// Pure DOM, not React — avoids reconciliation lag during fast keystrokes.
// State is created per-instance in the factory to avoid singleton conflicts.

interface ACState {
  tooltipEl: HTMLDivElement | null;
  selectedIndex: number;
  currentItems: Note[];
  activeState: { active: boolean; query: string; triggerPos: number };
  wikilinkFormatRef?: { current: string };
}

function createACState(): ACState {
  return {
    tooltipEl: null,
    selectedIndex: 0,
    currentItems: [],
    activeState: { active: false, query: "", triggerPos: 0 },
  };
}

function getTooltip(ac: ACState): HTMLDivElement {
  if (!ac.tooltipEl) {
    ac.tooltipEl = document.createElement("div");
    ac.tooltipEl.className = "grimoire-autocomplete";
    document.body.appendChild(ac.tooltipEl);
  }
  return ac.tooltipEl;
}

function renderTooltip(
  ac: ACState,
  view: EditorView,
  state: { active: boolean; query: string; triggerPos: number },
  notes: Note[]
) {
  const el = getTooltip(ac);
  ac.activeState = state;

  if (!state.active || notes.length === 0) {
    el.style.display = "none";
    return;
  }

  ac.currentItems = notes;

  const safePos = Math.min(
    state.triggerPos + state.query.length + 2,
    view.state.doc.content.size
  );
  const coords = view.coordsAtPos(safePos);
  el.style.display = "block";

  el.innerHTML = "";
  notes.forEach((note, i) => {
    const item = document.createElement("div");
    item.className =
      "grimoire-autocomplete-item" + (i === ac.selectedIndex ? " selected" : "");
    item.textContent = note.title;
    item.addEventListener("mousedown", (e) => {
      e.preventDefault();
      commitSelection(ac, view, state, note.title, ac.wikilinkFormatRef?.current);
    });
    el.appendChild(item);
  });

  const rect = el.getBoundingClientRect();
  const maxLeft = Math.max(8, window.innerWidth - (rect.width || 220) - 8);
  const clampedLeft = Math.max(8, Math.min(coords.left, maxLeft));
  const preferredTop = coords.bottom + 4;
  const popupHeight = rect.height || Math.min(220, notes.length * 30 + 8);
  const clampedTop =
    preferredTop + popupHeight > window.innerHeight - 8
      ? Math.max(8, coords.top - popupHeight - 4)
      : preferredTop;
  el.style.left = `${clampedLeft}px`;
  el.style.top = `${clampedTop}px`;
}

function hideTooltip(ac: ACState) {
  if (ac.tooltipEl) ac.tooltipEl.style.display = "none";
  ac.currentItems = [];
  ac.selectedIndex = 0;
}

function commitSelection(
  ac: ACState,
  view: EditorView,
  state: { triggerPos: number; query: string },
  title: string,
  format?: string
) {
  const from = state.triggerPos;
  const to = from + 2 + state.query.length;
  // "wikilink-alias" format: [[Title|]] with cursor inside alias
  const useAlias = format === "wikilink-alias";
  const linkText = useAlias ? `[[${title}|]]` : `[[${title}]]`;
  const cursorOffset = useAlias ? title.length + 3 : title.length + 4; // position after | or after ]]
  const tr = view.state.tr.replaceWith(
    from,
    to,
    view.state.schema.text(linkText)
  );
  tr.setSelection(
    TextSelection.create(tr.doc, from + cursorOffset)
  );
  view.dispatch(tr);
  view.focus();
  hideTooltip(ac);
}

// ─── Trigger detection ────────────────────────────────────────────────────────

const TRIGGER_RE = /\[\[([^\]\n]*)$/;

function detectTrigger(view: EditorView) {
  const { state } = view;
  const { from } = state.selection;
  const $from = state.doc.resolve(from);

  const textBefore = $from.parent.textBetween(
    Math.max(0, $from.parentOffset - 120),
    $from.parentOffset,
    undefined,
    "\0"
  );

  const match = TRIGGER_RE.exec(textBefore);
  if (!match) return { active: false, query: "", triggerPos: 0 };

  return {
    active: true,
    query: match[1],
    triggerPos: from - match[1].length - 2,
  };
}

function filterNotes(notes: Note[], query: string): Note[] {
  if (!query) return notes.slice(0, 8);
  const q = query.toLowerCase();
  return notes
    .filter((n) => n.title.toLowerCase().includes(q))
    .sort((a, b) => a.title.toLowerCase().indexOf(q) - b.title.toLowerCase().indexOf(q))
    .slice(0, 8);
}

// ─── Plugin factory ───────────────────────────────────────────────────────────

export function makeWikilinkAutocompletePlugin(
  notesRef: { current: Note[] },
  enabledRef: { current: boolean },
  wikilinkFormatRef?: { current: string }
) {
  const key = new PluginKey("grimoire-wikilink-ac");
  const ac = createACState();
  ac.wikilinkFormatRef = wikilinkFormatRef;

  return $prose(
    () =>
      new Plugin({
        key,

        view(_editorView) {
          return {
            update(view) {
              if (!enabledRef.current) {
                hideTooltip(ac);
                return;
              }
              const trigger = detectTrigger(view);
              if (!trigger.active) {
                hideTooltip(ac);
                return;
              }
              ac.selectedIndex = 0;
              renderTooltip(ac, view, trigger, filterNotes(notesRef.current, trigger.query));
            },
            destroy() {
              hideTooltip(ac);
              if (ac.tooltipEl) {
                ac.tooltipEl.remove();
                ac.tooltipEl = null;
              }
            },
          };
        },

        props: {
          handleKeyDown(view, event) {
            if (!enabledRef.current) return false;
            if (!ac.tooltipEl || ac.tooltipEl.style.display === "none") return false;

            if (event.key === "ArrowDown") {
              event.preventDefault();
              ac.selectedIndex = Math.min(ac.selectedIndex + 1, ac.currentItems.length - 1);
              renderTooltip(ac, view, ac.activeState, ac.currentItems);
              return true;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              ac.selectedIndex = Math.max(ac.selectedIndex - 1, 0);
              renderTooltip(ac, view, ac.activeState, ac.currentItems);
              return true;
            }
            if ((event.key === "Enter" || event.key === "Tab") && ac.currentItems[ac.selectedIndex]) {
              event.preventDefault();
              commitSelection(ac, view, ac.activeState, ac.currentItems[ac.selectedIndex].title, ac.wikilinkFormatRef?.current);
              return true;
            }
            if (event.key === "Escape") {
              hideTooltip(ac);
              return true;
            }
            return false;
          },
        },
      })
  );
}
