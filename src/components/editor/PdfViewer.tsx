import { useEffect, useState } from "react";
import { Copy, Check, FilePlus2, FileText } from "lucide-react";
import { useStore } from "@/store";
import { convertFileSrc, invoke } from "@/lib/bridge";
import { enqueueMeetingWrite } from "@/lib/connectors/connectorRuntime";

interface PdfViewerProps {
  noteId: string;
}

export default function PdfViewer({ noteId }: PdfViewerProps) {
  const vaultPath = useStore((s) => s.vaultPath);
  const note = useStore((s) => s.notes.find((n) => n.id === noteId));
  const navigateToNote = useStore((s) => s.navigateToNote);

  const [page, setPage] = useState<number>(() => {
    try {
      const saved = sessionStorage.getItem(`grimoire:pdf-page:${noteId}`);
      const n = saved ? parseInt(saved, 10) : 1;
      return Number.isFinite(n) && n >= 1 ? n : 1;
    } catch {
      return 1;
    }
  });
  const [pageInput, setPageInput] = useState(String(page));
  const [copied, setCopied] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError: boolean } | null>(null);

  useEffect(() => {
    setStatus(null);
    try {
      const saved = sessionStorage.getItem(`grimoire:pdf-page:${noteId}`);
      if (saved) {
        const n = parseInt(saved, 10);
        const valid = Number.isFinite(n) && n >= 1 ? n : 1;
        setPage(valid);
        setPageInput(String(valid));
        sessionStorage.removeItem(`grimoire:pdf-page:${noteId}`);
      } else {
        setPage(1);
        setPageInput("1");
      }
    } catch {
      setPage(1);
      setPageInput("1");
    }
  }, [noteId]);

  if (!vaultPath || !note) {
    return <div style={{ padding: 20, color: "var(--muted)", fontSize: 13 }}>PDF not found.</div>;
  }

  const absPath = `${vaultPath.replace(/\/+$/, "")}/${note.path.replace(/^\/+/, "")}`;
  const srcUrl = `${convertFileSrc(absPath)}#page=${page}`;
  const deepLink = `[[${note.path}#page=${page}]]`;

  const handleJumpPage = () => {
    const n = parseInt(pageInput, 10);
    if (Number.isFinite(n) && n >= 1) {
      setPage(n);
    }
  };

  const handleCopyDeepLink = () => {
    void navigator.clipboard.writeText(deepLink).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      (err) => {
        setStatus({ text: `Copy failed: ${err instanceof Error ? err.message : String(err)}`, isError: true });
      },
    );
  };

  const handleCreateAnnotation = async () => {
    const stem = (note.path.split("/").pop() ?? note.title).replace(/\.pdf$/i, "");
    const annPath = `Annotations/${stem}.md`;
    const entry = `\n## Page ${page}\n- Source: ${deepLink}\n- Quote: \n- Notes: \n`;
    setAnnotating(true);
    try {
      let writtenContent = "";
      await enqueueMeetingWrite(vaultPath, annPath, async () => {
        let existing = "";
        try {
          existing = await invoke<string>("read_file", { vault: vaultPath, path: annPath });
        } catch {
          existing = `---\ntitle: "${stem} — Annotations"\nsource: "${note.path}"\ntags: [pdf, annotations]\n---\n\n# ${stem} — Annotations\n`;
        }
        writtenContent = existing.trimEnd() + "\n" + entry;
        await invoke("write_file", { vault: vaultPath, path: annPath, content: writtenContent });
      });
      const st = useStore.getState();
      if (!st.notes.some((n) => n.id === annPath)) {
        const now = Date.now();
        st.addNote({
          id: annPath,
          title: stem,
          content: writtenContent,
          path: annPath,
          wordCount: writtenContent.split(/\s+/).filter(Boolean).length,
          createdAt: now,
          updatedAt: now,
          tags: ["pdf", "annotations"],
        });
      } else {
        st.forceSetNoteContent(annPath, writtenContent);
        st.bumpExternalVersion(annPath);
      }
      setStatus({ text: `Added page ${page} annotation to ${annPath}`, isError: false });
      navigateToNote(annPath);
    } catch (err) {
      setStatus({ text: `Annotation failed: ${err instanceof Error ? err.message : String(err)}`, isError: true });
    } finally {
      setAnnotating(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", width: "100%", background: "var(--crust)" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "8px 14px",
          background: "var(--base)",
          borderBottom: "1px solid var(--overlay)",
          fontSize: 12,
        }}
      >
        <FileText size={14} color="var(--mauve)" />
        <span style={{ fontWeight: 600, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {note.path}
        </span>

        <div style={{ display: "flex", alignItems: "center", gap: 4, marginLeft: "auto" }}>
          <label style={{ color: "var(--muted)", fontSize: 11 }}>Page:</label>
          <input
            type="number"
            min={1}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") handleJumpPage(); }}
            onBlur={handleJumpPage}
            style={{
              width: 56,
              padding: "3px 6px",
              fontSize: 12,
              borderRadius: 5,
              border: "1px solid var(--overlay)",
              background: "var(--surface)",
              color: "var(--text)",
            }}
          />
          <button
            type="button"
            onClick={handleCopyDeepLink}
            title={`Copy ${deepLink}`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "4px 8px",
              fontSize: 11,
              borderRadius: 6,
              border: "1px solid var(--overlay)",
              background: "var(--surface)",
              color: "var(--text)",
              cursor: "pointer",
            }}
          >
            {copied ? <Check size={12} color="var(--green)" /> : <Copy size={12} />}
            {copied ? "Copied!" : `Copy #page=${page}`}
          </button>
          <button
            type="button"
            disabled={annotating}
            onClick={() => void handleCreateAnnotation()}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "4px 8px",
              fontSize: 11,
              borderRadius: 6,
              border: "1px solid var(--mauve)",
              background: "var(--surface)",
              color: "var(--text)",
              cursor: annotating ? "wait" : "pointer",
              opacity: annotating ? 0.6 : 1,
            }}
          >
            <FilePlus2 size={12} /> {annotating ? "Saving…" : "Annotate Page"}
          </button>
        </div>
      </div>

      {status && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "5px 14px",
            fontSize: 11,
            background: "var(--mantle)",
            color: status.isError ? "var(--red)" : "var(--green)",
            borderBottom: "1px solid var(--overlay)",
          }}
        >
          <span>{status.text}</span>
          <button
            type="button"
            onClick={() => setStatus(null)}
            style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", fontSize: 12, padding: "0 4px" }}
            title="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      <iframe
        key={srcUrl}
        src={srcUrl}
        title={note.title}
        style={{ flex: 1, width: "100%", border: "none", background: "#2b2b2b" }}
      />
    </div>
  );
}
