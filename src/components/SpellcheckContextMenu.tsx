import { useEffect, useState } from "react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import ContextMenu from "@/components/ContextMenu";
import { buildSpellSuggestionItems, type SpellContext } from "@/lib/spellcheck";

/**
 * Spellcheck right-click menu for the CodeMirror-based editors (Source mode and
 * Vim mode). The WYSIWYG editor merges suggestions into its own rich context
 * menu (see GrimoireEditor); those CM editors have no context menu of their own,
 * so this root-level component renders a themed suggestions menu for them.
 *
 * Reading mode is non-editable, so the main process never reports a misspelled
 * word there and no menu appears.
 */
export default function SpellcheckContextMenu() {
  const { editorMode, vimMode } = useStore(
    useShallow((s) => ({ editorMode: s.editorMode, vimMode: s.vimMode }))
  );
  const [menu, setMenu] = useState<SpellContext | null>(null);

  // Only the CodeMirror surfaces are handled here; WYSIWYG (edit + !vim) owns its own.
  const isCodeMirror = editorMode === "source" || vimMode;

  useEffect(() => {
    const unsub = window.electronAPI?.on("editor:spellcheck-context", (...args: unknown[]) => {
      const data = args[0] as SpellContext | undefined;
      if (!data || !data.misspelledWord || !isCodeMirror) {
        setMenu(null);
        return;
      }
      setMenu(data);
    });
    return () => { unsub?.(); };
  }, [isCodeMirror]);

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
