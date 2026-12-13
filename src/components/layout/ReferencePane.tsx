/**
 * Split pane — a SECOND live editor beside the main one, so you can edit (or
 * reference) note A while editing note B. Each pane saves its own note.
 *
 * Editor-dependent features (FindBar, AI toolbar, template insert) read the
 * single active-view ref, which now follows FOCUS (GrimoireEditor registers on
 * focusin) — so they operate on whichever pane you're typing in.
 */
import React from "react";
import { X, Columns2 } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import GrimoireEditor from "@/components/editor/GrimoireEditor";
import { commitLiveEditorContent } from "@/lib/liveContent";
import { isImageFile, isHtmlFile } from "@/lib/fileTypes";

const ExcalidrawView = React.lazy(() => import("@/components/editor/ExcalidrawView"));
const CanvasView = React.lazy(() => import("@/components/editor/CanvasView"));
const PdfViewer = React.lazy(() => import("@/components/editor/PdfViewer"));
const ImageViewer = React.lazy(() => import("@/components/editor/ImageViewer"));
const HtmlViewer = React.lazy(() => import("@/components/editor/HtmlViewer"));

interface ReferencePaneProps {
  noteId: string;
  content: string;
  contentReady: boolean;
  editorKey: string;
  onChange: (content: string) => void;
}

export default function ReferencePane({ noteId, content, contentReady, editorKey, onChange }: ReferencePaneProps) {
  const { notes, setSplitNoteId, activeId } = useStore(useShallow((s) => ({
    notes: s.notes,
    setSplitNoteId: s.setSplitNoteId,
    activeId: s.activeTabId ?? s.activeNoteId,
  })));

  const note = notes.find((n) => n.id === noteId);
  if (!note) return null; // target removed/renamed — App clears splitNoteId

  const lowerPath = note.path.toLowerCase();
  const isExcalidraw = lowerPath.endsWith(".excalidraw");
  const isCanvas = lowerPath.endsWith(".canvas");
  const isPdf = lowerPath.endsWith(".pdf");
  const isImage = isImageFile(note.path);
  const isHtml = isHtmlFile(note.path);

  return (
    <div style={styles.pane}>
      <div style={styles.header}>
        <Columns2 size={12} style={{ flexShrink: 0, opacity: 0.6 }} />
        <span style={styles.title} title={note.title}>{note.title}</span>
        <span style={styles.badge}>split</span>
        <button
          type="button"
          style={styles.closeBtn}
          onClick={() => {
            if (!isExcalidraw && !isCanvas && !isPdf && !isImage && !isHtml) {
              commitLiveEditorContent(noteId);
            }
            setSplitNoteId(null);
          }}
          title="Close split pane (the note stays in your vault)"
        >
          <X size={14} />
        </button>
      </div>
      <div style={styles.body}>
        {isExcalidraw ? (
          <React.Suspense fallback={<div style={styles.loading}>Loading Excalidraw…</div>}>
            <ExcalidrawView key={noteId} noteId={noteId} />
          </React.Suspense>
        ) : isCanvas ? (
          <React.Suspense fallback={<div style={styles.loading}>Loading Canvas…</div>}>
            <CanvasView key={noteId} noteId={noteId} />
          </React.Suspense>
        ) : isPdf ? (
          <React.Suspense fallback={<div style={styles.loading}>Loading PDF…</div>}>
            <PdfViewer key={noteId} noteId={noteId} />
          </React.Suspense>
        ) : isImage ? (
          <React.Suspense fallback={<div style={styles.loading}>Loading image…</div>}>
            <ImageViewer key={noteId} noteId={noteId} />
          </React.Suspense>
        ) : isHtml ? (
          <React.Suspense fallback={<div style={styles.loading}>Loading HTML visual…</div>}>
            <HtmlViewer
              key={`${noteId}:${activeId === noteId ? "ro" : "rw"}`}
              noteId={noteId}
              readOnlyOverride={activeId === noteId}
            />
          </React.Suspense>
        ) : contentReady ? (
          <GrimoireEditor key={editorKey} noteId={noteId} content={content} onChange={onChange} />
        ) : (
          <div style={styles.loading}>Loading note…</div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  pane: { display: "flex", flexDirection: "column", height: "100%", width: "100%", minWidth: 0, background: "var(--bg)", borderLeft: "1px solid var(--overlay)" },
  header: { display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", borderBottom: "1px solid var(--overlay)", flexShrink: 0 },
  title: { flex: 1, fontSize: 12, fontWeight: 600, color: "var(--text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  badge: { fontSize: 9, color: "var(--muted)", background: "var(--overlay)", padding: "1px 6px", borderRadius: 8, textTransform: "uppercase", flexShrink: 0 },
  closeBtn: { display: "flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, border: "none", background: "transparent", color: "var(--muted)", cursor: "pointer", borderRadius: 4, flexShrink: 0 },
  body: { flex: 1, overflow: "hidden", overflowX: "clip", display: "flex", flexDirection: "column", minHeight: 0, position: "relative" },
  loading: { flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 13 },
};
