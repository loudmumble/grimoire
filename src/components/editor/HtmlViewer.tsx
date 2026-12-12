import React, { useEffect, useRef, useState, useCallback } from "react";
import { Code2, Columns2, Eye, RefreshCw, Save } from "lucide-react";
import { useStore } from "@/store";
import { invoke, getBridge } from "@/lib/bridge";
import { createSandboxedHtmlIframe, type SandboxedIframeHandle } from "@/lib/htmlSandbox";
import { enqueueHtmlWrite, awaitPendingHtmlWrites } from "@/lib/htmlWriteQueue";

interface HtmlViewerProps {
  noteId: string;
}

type ViewMode = "preview" | "split" | "source";

function buildHtmlConflictPath(notePath: string): string {
  const dot = notePath.lastIndexOf(".");
  const stem = dot > 0 ? notePath.slice(0, dot) : notePath;
  const ext = dot > 0 ? notePath.slice(dot) : ".html";
  return `${stem}.conflict-${Date.now()}${ext}`;
}

export default function HtmlViewer({ noteId }: HtmlViewerProps) {
  const vaultPath = useStore((s) => s.vaultPath);
  const notes = useStore((s) => s.notes);
  const theme = useStore((s) => s.theme);
  const autoSaveEnabled = useStore((s) => s.autoSaveEnabled);
  const autoSaveInterval = useStore((s) => s.autoSaveInterval);
  const isReadOnly = useStore((s) => s.readOnlyNoteIds.includes(noteId));
  const externalVersion = useStore((s) => s.externalVersions[noteId] ?? 0);
  const note = notes.find((n) => n.id === noteId);
  const notePath = note?.path ?? null;

  const isMobile = getBridge().isMobile;
  const [mode, setMode] = useState<ViewMode>(isMobile ? "preview" : "split");
  const [source, setSource] = useState("");
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [hasUnsaved, setHasUnsaved] = useState(false);

  const previewHostRef = useRef<HTMLDivElement>(null);
  const iframeHandleRef = useRef<SandboxedIframeHandle | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadGenRef = useRef(0);
  const latestSourceRef = useRef("");
  const lastDiskContentRef = useRef<string | null>(null);
  const revisionRef = useRef(0);
  const savedRevisionRef = useRef(0);

  const loadHtml = useCallback(async () => {
    if (!vaultPath || !notePath) return;
    const gen = ++loadGenRef.current;
    setLoadState("loading");
    setLoadError(null);
    try {
      // Wait for any in-flight write for this path (e.g. from a quick close/reopen)
      await awaitPendingHtmlWrites(vaultPath, notePath);
      if (gen !== loadGenRef.current) return;
      const raw = await invoke<string>("read_file", { vault: vaultPath, path: notePath });
      if (gen !== loadGenRef.current) return;
      latestSourceRef.current = raw;
      lastDiskContentRef.current = raw;
      setSource(raw);
      if (useStore.getState().vaultPath === vaultPath) {
        useStore.getState().forceSetNoteContent(noteId, raw);
        useStore.getState().markSaved(noteId);
      }
      setLoadState("ready");
      setHasUnsaved(false);
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setLoadError(err instanceof Error ? err.message : String(err));
      setLoadState("error");
    }
  }, [vaultPath, notePath, noteId]);

  useEffect(() => {
    const genRef = loadGenRef;
    void loadHtml();
    return () => {
      genRef.current++;
    };
  }, [loadHtml]);

  const initialExternalRef = useRef(true);
  useEffect(() => {
    if (initialExternalRef.current) {
      initialExternalRef.current = false;
      return;
    }
    if (savedRevisionRef.current < revisionRef.current) return;
    void loadHtml();
  }, [externalVersion, loadHtml]);

  const writeWithConflictCheck = useCallback(
    async (vp: string, pathToWrite: string, text: string) => {
      const baseline = lastDiskContentRef.current;
      if (baseline !== null) {
        try {
          const onDisk = await invoke<string>("read_file", { vault: vp, path: pathToWrite });
          if (onDisk !== baseline && onDisk !== text) {
            // External writer modified the file while local buffer was dirty;
            // preserve the competing version in a conflict sidecar before saving.
            const conflictPath = buildHtmlConflictPath(pathToWrite);
            await invoke("create_file_exclusive", {
              vault: vp,
              path: conflictPath,
              content: onDisk,
            }).catch(() => { /* best-effort backup */ });
          }
        } catch {
          // File may not exist yet or cannot be read — proceed with write
        }
      }
      await invoke("write_file", { vault: vp, path: pathToWrite, content: text });
      lastDiskContentRef.current = text;
    },
    [],
  );

  const flushSave = useCallback(
    async (text: string, targetRev: number) => {
      if (!vaultPath || !notePath || useStore.getState().readOnlyNoteIds.includes(noteId)) return;
      await enqueueHtmlWrite(vaultPath, notePath, async () => {
        try {
          await writeWithConflictCheck(vaultPath, notePath, text);
          if (targetRev > savedRevisionRef.current) {
            savedRevisionRef.current = targetRev;
          }
          if (savedRevisionRef.current >= revisionRef.current) {
            setHasUnsaved(false);
          }
          const st = useStore.getState();
          if (st.vaultPath === vaultPath && st.noteContent.get(noteId) === text) {
            st.markSaved(noteId);
          }
          setSaveError(null);
        } catch (err) {
          setSaveError(err instanceof Error ? err.message : String(err));
        }
      });
    },
    [vaultPath, notePath, noteId, writeWithConflictCheck],
  );

  const scheduleSave = useCallback(
    (nextText: string) => {
      latestSourceRef.current = nextText;
      const rev = ++revisionRef.current;
      setHasUnsaved(true);
      useStore.getState().forceSetNoteContent(noteId, nextText);
      useStore.getState().markUnsaved(noteId);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (!autoSaveEnabled) return;
      const delayMs = Math.max(400, (autoSaveInterval || 1) * 1000);
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void flushSave(nextText, rev);
      }, delayMs);
    },
    [flushSave, noteId, autoSaveEnabled, autoSaveInterval],
  );

  // Flush pending edits on unmount through the same shared per-path write queue
  useEffect(() => {
    const revRef = revisionRef;
    const savedRef = savedRevisionRef;
    const srcRef = latestSourceRef;
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (previewTimerRef.current) {
        clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      const st = useStore.getState();
      const stillAtPath =
        Boolean(vaultPath && notePath) &&
        st.vaultPath === vaultPath &&
        st.notes.some((n) => n.id === noteId && n.path === notePath);
      if (
        stillAtPath &&
        savedRef.current < revRef.current &&
        vaultPath &&
        notePath &&
        !st.readOnlyNoteIds.includes(noteId)
      ) {
        const finalText = srcRef.current;
        const finalRev = revRef.current;
        void enqueueHtmlWrite(vaultPath, notePath, async () => {
          try {
            await writeWithConflictCheck(vaultPath, notePath, finalText);
            if (finalRev > savedRef.current) savedRef.current = finalRev;
            const cur = useStore.getState();
            if (cur.vaultPath === vaultPath && cur.noteContent.get(noteId) === finalText) {
              cur.markSaved(noteId);
            }
          } catch { /* best-effort */ }
        });
      }
    };
  }, [vaultPath, notePath, noteId, writeWithConflictCheck]);

  // Mount & update sandboxed iframe when preview is visible
  const showPreview = mode === "preview" || mode === "split";
  useEffect(() => {
    if (!showPreview || loadState !== "ready") {
      iframeHandleRef.current?.destroy();
      iframeHandleRef.current = null;
      return;
    }
    const host = previewHostRef.current;
    if (!host) return;
    host.innerHTML = "";
    const handle = createSandboxedHtmlIframe(latestSourceRef.current, {
      fixedHeight: "100%",
      autoResize: false,
      title: notePath ?? "HTML Preview",
    });
    handle.iframe.style.height = "100%";
    host.appendChild(handle.iframe);
    iframeHandleRef.current = handle;
    return () => {
      handle.destroy();
      if (iframeHandleRef.current === handle) {
        iframeHandleRef.current = null;
      }
    };
  }, [showPreview, loadState, notePath, theme]);

  // Debounced live preview update while typing
  const updatePreviewDebounced = useCallback((nextHtml: string) => {
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    previewTimerRef.current = setTimeout(() => {
      previewTimerRef.current = null;
      iframeHandleRef.current?.update(nextHtml);
    }, 250);
  }, []);

  const handleChange = (nextText: string) => {
    if (isReadOnly) return;
    setSource(nextText);
    scheduleSave(nextText);
    updatePreviewDebounced(nextText);
  };

  const handleManualSave = () => {
    if (isReadOnly) return;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    void flushSave(latestSourceRef.current, revisionRef.current);
  };

  const handleRefresh = () => {
    iframeHandleRef.current?.update(latestSourceRef.current);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isReadOnly) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      handleManualSave();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const next = source.slice(0, start) + "  " + source.slice(end);
      handleChange(next);
      requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + 2;
      });
    }
  };

  if (loadState === "loading") {
    return (
      <div style={{ flex: 1, height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 13 }}>
        Loading HTML visual...
      </div>
    );
  }

  if (loadState === "error") {
    return (
      <div style={{ flex: 1, height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, color: "var(--red)", fontSize: 13, padding: 24 }}>
        <div>Failed to load {notePath}: {loadError}</div>
        <button
          type="button"
          onClick={() => void loadHtml()}
          style={{ padding: "5px 12px", borderRadius: 6, border: "1px solid var(--overlay)", background: "var(--surface)", color: "var(--text)", cursor: "pointer", fontSize: 12 }}
        >
          Retry
        </button>
      </div>
    );
  }

  const modeBtnStyle = (active: boolean): React.CSSProperties => ({
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    padding: "3px 9px",
    borderRadius: 5,
    border: "1px solid " + (active ? "var(--accent)" : "var(--overlay)"),
    background: active ? "var(--surface)" : "transparent",
    color: active ? "var(--text)" : "var(--muted)",
    fontSize: 11,
    fontWeight: active ? 600 : 400,
    cursor: "pointer",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", width: "100%", background: "var(--bg)", overflow: "hidden" }}>
      {/* Toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "6px 12px",
          borderBottom: "1px solid var(--overlay)",
          background: "var(--surface)",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button type="button" style={modeBtnStyle(mode === "preview")} onClick={() => setMode("preview")} title="Preview only">
            <Eye size={12} /> Preview
          </button>
          {!isMobile && (
            <button type="button" style={modeBtnStyle(mode === "split")} onClick={() => setMode("split")} title="Side-by-side editor and live preview">
              <Columns2 size={12} /> Split
            </button>
          )}
          <button type="button" style={modeBtnStyle(mode === "source")} onClick={() => setMode("source")} title="HTML source only">
            <Code2 size={12} /> Source
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 11, color: saveError ? "var(--red)" : "var(--muted)" }}>
            {isReadOnly ? "Read-only" : saveError ? `Save failed: ${saveError}` : hasUnsaved ? "Unsaved changes" : "Sandboxed HTML"}
          </span>
          {showPreview && (
            <button
              type="button"
              onClick={handleRefresh}
              title="Reload preview"
              style={{
                display: "inline-flex", alignItems: "center", justifyContent: "center",
                width: 24, height: 24, borderRadius: 4, border: "1px solid var(--overlay)",
                background: "transparent", color: "var(--muted)", cursor: "pointer",
              }}
            >
              <RefreshCw size={12} />
            </button>
          )}
          {!isReadOnly && (
            <button
              type="button"
              onClick={handleManualSave}
              title="Save (Ctrl+S)"
              style={{
                display: "inline-flex", alignItems: "center", gap: 4,
                padding: "3px 8px", borderRadius: 4, border: "1px solid var(--overlay)",
                background: hasUnsaved ? "var(--accent)" : "transparent",
                color: hasUnsaved ? "var(--bg)" : "var(--muted)",
                fontSize: 11, fontWeight: 500, cursor: "pointer",
              }}
            >
              <Save size={12} /> Save
            </button>
          )}
        </div>
      </div>

      {/* Main split/single surface */}
      <div style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>
        {(mode === "source" || mode === "split") && (
          <textarea
            value={source}
            readOnly={isReadOnly}
            onChange={(e) => handleChange(e.target.value)}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            aria-label="HTML source editor"
            style={{
              flex: 1,
              minWidth: 0,
              height: "100%",
              resize: "none",
              border: "none",
              borderRight: mode === "split" ? "1px solid var(--overlay)" : "none",
              outline: "none",
              padding: "14px 16px",
              background: "var(--bg)",
              color: "var(--text)",
              fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
              fontSize: 13,
              lineHeight: 1.55,
              tabSize: 2,
            }}
          />
        )}
        {showPreview && (
          <div
            ref={previewHostRef}
            style={{
              flex: 1,
              minWidth: 0,
              height: "100%",
              overflow: "hidden",
              background: "var(--bg)",
            }}
          />
        )}
      </div>
    </div>
  );
}
