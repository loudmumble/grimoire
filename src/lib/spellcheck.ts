import type { MenuItemDef } from "@/components/ContextMenu";
import { invoke } from "@/lib/bridge";

export interface SpellContext {
  x: number;
  y: number;
  misspelledWord: string;
  suggestions: string[];
  isEditable: boolean;
}

/**
 * Build the context-menu rows for a misspelled word: each dictionary
 * suggestion (replaces the word via Chromium's spellchecker) plus an
 * "Add to Dictionary" action. Returns [] when there is no misspelled word, so
 * callers can unconditionally prepend. No trailing separator — the caller adds
 * one when concatenating with further items.
 */
export function buildSpellSuggestionItems(spell: SpellContext | null): MenuItemDef[] {
  if (!spell || !spell.misspelledWord) return [];
  const items: MenuItemDef[] = [];

  if (spell.suggestions.length > 0) {
    for (const s of spell.suggestions) {
      items.push({ label: s, onClick: () => void invoke("spellcheck:replace", { text: s }) });
    }
  } else {
    items.push({ label: "No suggestions", disabled: true });
  }

  items.push({
    label: "Add to Dictionary",
    onClick: () => void invoke("spellcheck:add-word", { word: spell.misspelledWord }),
  });

  return items;
}
