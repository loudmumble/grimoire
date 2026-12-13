import { useEffect, useState } from "react";
import ContextMenu from "@/components/ContextMenu";
import { buildSpellSuggestionItems, type SpellContext } from "@/lib/spellcheck";

/**
 * Fallback spellcheck right-click menu for non-editor inputs (e.g. dialogs,
 * settings, search boxes). WYSIWYG (GrimoireEditor), SourceEditor, and
 * VimEditor all own their own rich context menus with merged spellcheck
 * suggestions, so this component yields whenever focus is inside an editor.
 */
export default function SpellcheckContextMenu() {
  const [menu, setMenu] = useState<SpellContext | null>(null);

  useEffect(() => {
    const unsub = window.electronAPI?.on("editor:spellcheck-context", (...args: unknown[]) => {
      const data = args[0] as SpellContext | undefined;
      if (!data || !data.misspelledWord) {
        setMenu(null);
        return;
      }
      // Yield to editor-owned context menus (ProseMirror / CodeMirror / HtmlViewer)
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest(".ProseMirror, .cm-editor, [data-html-source-editor]")) {
        setMenu(null);
        return;
      }
      setMenu(data);
    });
    return () => { unsub?.(); };
  }, []);

  if (!menu) return null;
  return (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      items={buildSpellSuggestionItems(menu)}
      onClose={() => setMenu(null)}
    />
  );
}
