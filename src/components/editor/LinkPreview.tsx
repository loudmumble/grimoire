import { useState, useEffect, useRef, useCallback } from "react";
import { marked } from "marked";
import { useStore, Note } from "@/store";
import { sanitizeHtml } from "@/lib/sanitize";

export default function LinkPreview() {
  const notes = useStore((s) => s.notes);
  const [preview, setPreview] = useState<{ note: Note; x: number; y: number } | null>(null);
  const previewLiveContent = useStore((s) =>
    preview ? (s.noteContent.get(preview.note.id) ?? preview.note.content) : "",
  );
  const hideTimer = useRef<ReturnType<typeof setTimeout>>();
  const previewRef = useRef<HTMLDivElement>(null);

  const showPreview = useCallback(
    (target: string, x: number, y: number) => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      const lower = target.trim().toLowerCase();
      const withMd = lower.endsWith(".md") ? lower : `${lower}.md`;
      const note = notes.find(
        (n) =>
          n.title.toLowerCase() === lower ||
          n.path.toLowerCase() === lower ||
          n.path.toLowerCase() === withMd,
      );
      if (note) {
        const st = useStore.getState();
        if (!st.noteContent.get(note.id)) {
          void st.loadNoteContent(note.id);
        }
        const maxX = Math.max(4, window.innerWidth - 340);
        const maxY = Math.max(4, window.innerHeight - 260);
        setPreview({ note, x: Math.max(4, Math.min(x, maxX)), y: Math.max(4, Math.min(y + 20, maxY)) });
      }
    },
    [notes]
  );

  const hidePreview = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setPreview(null), 200);
  }, []);

  const keepPreview = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);

  useEffect(() => {
    const handleMouseOver = (e: MouseEvent) => {
      const el = (e.target as HTMLElement).closest(".grimoire-wikilink") as HTMLElement | null;
      if (el) {
        const target = el.getAttribute("data-target") ?? el.textContent ?? "";
        const rect = el.getBoundingClientRect();
        showPreview(target, rect.left, rect.bottom);
      } else if (!previewRef.current?.contains(e.target as Node)) {
        hidePreview();
      }
    };

    // Clicking a link swaps the note, which removes the hovered link from the
    // page without a mouseout: the preview used to stay up over the new note.
    const handleDismiss = (e: Event) => {
      if (previewRef.current?.contains(e.target as Node)) return;
      if (hideTimer.current) clearTimeout(hideTimer.current);
      setPreview(null);
    };

    const handleMouseOut = (e: MouseEvent) => {
      const el = (e.target as HTMLElement).closest(".grimoire-wikilink");
      if (el) hidePreview();
    };

    document.addEventListener("mouseover", handleMouseOver);
    document.addEventListener("mouseout", handleMouseOut);
    document.addEventListener("mousedown", handleDismiss, true);
    document.addEventListener("keydown", handleDismiss, true);
    return () => {
      document.removeEventListener("mouseover", handleMouseOver);
      document.removeEventListener("mouseout", handleMouseOut);
      document.removeEventListener("mousedown", handleDismiss, true);
      document.removeEventListener("keydown", handleDismiss, true);
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [showPreview, hidePreview]);

  if (!preview) return null;

  const stripped = previewLiveContent.replace(/^---[\s\S]*?---\r?\n/, "");
  const previewContent = stripped.slice(0, 600);
  const html = marked.parse(previewContent, { async: false });

  return (
    <div
      ref={previewRef}
      onMouseEnter={keepPreview}
      onMouseLeave={hidePreview}
      style={{
        position: "fixed",
        left: preview.x,
        top: preview.y,
        width: 320,
        maxHeight: 240,
        background: "var(--surface)",
        border: "1px solid var(--overlay)",
        borderRadius: 8,
        boxShadow: "0 8px 32px rgba(0,0,0,0.4)",
        zIndex: 1000,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Title bar */}
      <div
        style={{
          padding: "6px 10px",
          borderBottom: "1px solid var(--overlay)",
          background: "var(--mantle)",
          fontSize: 11,
          fontWeight: 600,
          color: "var(--lavender)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {preview.note.title}
      </div>
      {/* Content preview */}
      <div
        className="grimoire-prose"
        style={{
          padding: "8px 10px",
          fontSize: 11,
          lineHeight: 1.5,
          overflow: "hidden",
          maxHeight: 190,
          color: "var(--subtext)",
          maxWidth: "none",
        }}
        dangerouslySetInnerHTML={{ __html: sanitizeHtml(html) }}
      />
    </div>
  );
}
