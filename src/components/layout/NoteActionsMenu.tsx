import React, { useRef, useState } from "react";
import { MoreVertical } from "lucide-react";
import { useStore, type Note } from "@/store";
import { useShallow } from "zustand/react/shallow";
import ContextMenu from "@/components/ContextMenu";
import { buildNoteFileMenu } from "@/components/menus/noteMenus";
import { isMobilePlatform } from "@/lib/noteActions";

interface NoteActionsMenuProps {
  note: Note;
}

const triggerBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 26,
  height: 26,
  borderRadius: 4,
  border: "none",
  background: "transparent",
  color: "var(--muted)",
  cursor: "pointer",
  padding: 0,
  transition: "background 0.1s, color 0.1s",
};

/**
 * The note's "more options" (⋮) button. Its menu is the shared note menu
 * (components/menus/noteMenus.tsx), the same one the tab bar, file explorer
 * and editor menus use, so the actions behave identically everywhere.
 */
export default function NoteActionsMenu({ note }: NoteActionsMenuProps) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const { starredNoteIds, editorMode, showPreview, vimMode, readOnlyNoteIds } = useStore(useShallow((s) => ({
    starredNoteIds: s.starredNoteIds,
    editorMode: s.editorMode,
    showPreview: s.showPreview,
    vimMode: s.vimMode,
    readOnlyNoteIds: s.readOnlyNoteIds,
  })));
  const locked = readOnlyNoteIds.includes(note.id);

  const toggle = () => {
    if (anchor) { setAnchor(null); return; }
    const r = btnRef.current?.getBoundingClientRect();
    // Right-align under the button; ContextMenu clamps it to the window.
    setAnchor(r ? { x: r.right - 240, y: r.bottom + 4 } : { x: 0, y: 0 });
  };

  return (
    <div style={{ position: "relative", display: "inline-flex" }}>
      <button
        ref={btnRef}
        onClick={toggle}
        aria-haspopup="true"
        aria-expanded={anchor !== null}
        aria-label="Note actions"
        title="Note actions"
        style={triggerBtnStyle}
      >
        <MoreVertical size={16} />
      </button>
      {anchor && (
        <ContextMenu
          x={anchor.x}
          y={anchor.y}
          onClose={() => setAnchor(null)}
          items={buildNoteFileMenu({
            surface: "more",
            note,
            mobile: isMobilePlatform(),
            starred: starredNoteIds.includes(note.id),
            editorMode,
            showPreview,
            vimActive: vimMode && editorMode === "edit" && !locked,
            locked,
          })}
        />
      )}
    </div>
  );
}
