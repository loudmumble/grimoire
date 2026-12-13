import React, { useEffect, useRef, useState, useCallback } from "react";
import { Plus, FileText, Square, Link2, Trash2, ZoomIn, ZoomOut, Maximize2 } from "lucide-react";
import { useStore } from "@/store";
import { invoke } from "@/lib/bridge";
import {
  parseCanvasJson,
  serializeCanvasJson,
  createCanvasId,
  addCanvasNode,
  updateCanvasNode,
  deleteCanvasNode,
  addCanvasEdge,
  deleteCanvasEdge,
  getNodeAnchor,
  type CanvasDocument,
  type CanvasNode,
} from "@/lib/canvas/jsonCanvas";

interface CanvasViewProps {
  noteId: string;
}

export default function CanvasView({ noteId }: CanvasViewProps) {
  const vaultPath = useStore((s) => s.vaultPath);
  const notes = useStore((s) => s.notes);
  const navigateToNote = useStore((s) => s.navigateToNote);
  const externalVersion = useStore((s) => s.externalVersions[noteId] ?? 0);
  const externalContent = useStore((s) => s.noteContent.get(noteId));
  const note = notes.find((n) => n.id === noteId);
  const notePath = note?.path ?? null;

  const [doc, setDoc] = useState<CanvasDocument>({ nodes: [], edges: [] });
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const [pan, setPan] = useState({ x: 80, y: 80 });
  const [zoom, setZoom] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [notePickerOpen, setNotePickerOpen] = useState(false);
  const [notePickerQuery, setNotePickerQuery] = useState("");

  const draggingRef = useRef<{
    kind: "pan" | "node" | "resize";
    nodeId?: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW?: number;
    origH?: number;
  } | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadGenRef = useRef(0);
  const latestDocRef = useRef<CanvasDocument>(doc);
  const revisionRef = useRef(0);
  const savedRevisionRef = useRef(0);

  const loadCanvas = useCallback(async () => {
    if (!vaultPath || !notePath) return;
    const gen = ++loadGenRef.current;
    setLoadState("loading");
    setLoadError(null);
    try {
      const raw = await invoke<string>("read_file", { vault: vaultPath, path: notePath });
      if (gen !== loadGenRef.current) return;
      const parsed = parseCanvasJson(raw);
      latestDocRef.current = parsed;
      setDoc(parsed);
      setLoadState("ready");
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setLoadError(err instanceof Error ? err.message : String(err));
      setLoadState("error");
    }
  }, [vaultPath, notePath]);

  useEffect(() => {
    const genRef = loadGenRef;
    void loadCanvas();
    return () => { genRef.current++; };
  }, [loadCanvas]);

  const initialExternalRef = useRef(true);
  useEffect(() => {
    if (initialExternalRef.current) {
      initialExternalRef.current = false;
      return;
    }
    if (savedRevisionRef.current < revisionRef.current) return;
    void loadCanvas();
  }, [externalVersion, externalContent, loadCanvas]);

  const flushSave = useCallback(
    async (targetDoc: CanvasDocument, targetRev: number) => {
      if (!vaultPath || !notePath || useStore.getState().readOnlyNoteIds.includes(noteId)) return;
      try {
        await invoke("write_file", {
          vault: vaultPath,
          path: notePath,
          content: serializeCanvasJson(targetDoc),
        });
        if (targetRev > savedRevisionRef.current) {
          savedRevisionRef.current = targetRev;
        }
        if (savedRevisionRef.current >= revisionRef.current) {
          setSaveError(null);
          setHasUnsaved(false);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setSaveError(msg);
        setHasUnsaved(true);
      }
    },
    [vaultPath, notePath, noteId],
  );

  // Flush any pending unsaved revision cleanly on unmount (e.g. switching canvases)
  useEffect(() => {
    const rev = revisionRef;
    const saved = savedRevisionRef;
    const latest = latestDocRef;
    const timer = saveTimerRef;
    return () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      if (rev.current > saved.current && vaultPath && notePath && !useStore.getState().readOnlyNoteIds.includes(noteId)) {
        void invoke("write_file", {
          vault: vaultPath,
          path: notePath,
          content: serializeCanvasJson(latest.current),
        }).catch(() => { /* best-effort flush on unmount */ });
      }
    };
  }, [vaultPath, notePath, noteId]);

  const scheduleSave = useCallback(
    (nextDoc: CanvasDocument, rev: number) => {
      if (!vaultPath || !notePath) return;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void flushSave(nextDoc, rev);
      }, 350);
    },
    [vaultPath, notePath, flushSave],
  );

  const mutate = useCallback(
    (updater: (prev: CanvasDocument) => CanvasDocument) => {
      if (loadState !== "ready") return;
      if (useStore.getState().readOnlyNoteIds.includes(noteId)) return;
      setDoc((prev) => {
        const next = updater(prev);
        latestDocRef.current = next;
        const rev = ++revisionRef.current;
        setHasUnsaved(true);
        scheduleSave(next, rev);
        return next;
      });
    },
    [loadState, noteId, scheduleSave],
  );

  const canvasRootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const d = draggingRef.current;
      if (!d) return;
      const dx = (e.clientX - d.startX) / zoom;
      const dy = (e.clientY - d.startY) / zoom;
      if (d.kind === "pan") {
        setPan({ x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) });
      } else if (d.kind === "node" && d.nodeId) {
        mutate((prev) =>
          updateCanvasNode(prev, d.nodeId!, {
            x: Math.round(d.origX + dx),
            y: Math.round(d.origY + dy),
          }),
        );
      } else if (d.kind === "resize" && d.nodeId) {
        mutate((prev) =>
          updateCanvasNode(prev, d.nodeId!, {
            width: Math.max(140, Math.round((d.origW ?? 240) + dx)),
            height: Math.max(80, Math.round((d.origH ?? 140) + dy)),
          }),
        );
      }
    };
    const onMouseUp = () => {
      draggingRef.current = null;
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [zoom, mutate]);

  useEffect(() => {
    const el = canvasRootRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setZoom((z) => Math.max(0.35, Math.min(2.5, Number((z - e.deltaY * 0.001).toFixed(2)))));
      } else {
        setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const handleAddText = () => {
    const id = createCanvasId();
    mutate((prev) =>
      addCanvasNode(prev, {
        id,
        type: "text",
        text: "New card…",
        x: Math.round((-pan.x + 120) / zoom),
        y: Math.round((-pan.y + 100) / zoom),
        width: 260,
        height: 140,
      }),
    );
    setSelectedId(id);
  };

  const handleAddGroup = () => {
    const id = createCanvasId();
    mutate((prev) =>
      addCanvasNode(prev, {
        id,
        type: "group",
        label: "Group",
        x: Math.round((-pan.x + 80) / zoom),
        y: Math.round((-pan.y + 80) / zoom),
        width: 420,
        height: 280,
      }),
    );
    setSelectedId(id);
  };

  const handleAddFileNode = (filePath: string) => {
    const id = createCanvasId();
    mutate((prev) =>
      addCanvasNode(prev, {
        id,
        type: "file",
        file: filePath,
        x: Math.round((-pan.x + 160) / zoom),
        y: Math.round((-pan.y + 120) / zoom),
        width: 280,
        height: 160,
      }),
    );
    setSelectedId(id);
    setNotePickerOpen(false);
  };

  const handleNodeClick = (node: CanvasNode) => {
    if (connectFrom) {
      if (connectFrom !== node.id) {
        mutate((prev) =>
          addCanvasEdge(prev, {
            id: createCanvasId(),
            fromNode: connectFrom,
            fromSide: "right",
            toNode: node.id,
            toSide: "left",
            toEnd: "arrow",
          }),
        );
      }
      setConnectFrom(null);
      return;
    }
    setSelectedId(node.id);
  };

  const handleFit = () => {
    setPan({ x: 80, y: 80 });
    setZoom(1);
  };

  const nodeMap = new Map(doc.nodes.map((n) => [n.id, n]));
  const pickerQ = notePickerQuery.trim().toLowerCase();
  const mdNotes = notes
    .filter((n) => {
      if (!n.path.toLowerCase().endsWith(".md")) return false;
      if (!pickerQ) return true;
      return n.title.toLowerCase().includes(pickerQ) || n.path.toLowerCase().includes(pickerQ);
    })
    .slice(0, 200);

  if (loadState === "loading") {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: "var(--muted)", fontSize: 13 }}>
        Loading canvas…
      </div>
    );
  }

  if (loadState === "error") {
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, height: "100%", color: "var(--red)", fontSize: 13 }}>
        <div>Failed to load canvas: {loadError || "Unknown error"}</div>
        <button type="button" onClick={() => void loadCanvas()} style={tbBtnStyle}>
          Retry Load
        </button>
      </div>
    );
  }

  return (
    <div
      ref={canvasRootRef}
      style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden", background: "var(--crust)", userSelect: "none" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setSelectedId(null);
          draggingRef.current = { kind: "pan", startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
        }
      }}
    >
      {saveError && (
        <div
          style={{
            position: "absolute",
            bottom: 14,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 35,
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "6px 12px",
            borderRadius: 8,
            background: "var(--base)",
            border: "1px solid var(--red)",
            color: "var(--red)",
            fontSize: 12,
            boxShadow: "0 6px 20px rgba(0,0,0,0.35)",
          }}
        >
          <span>Unsaved canvas changes — save failed: {saveError}</span>
          <button
            type="button"
            onClick={() => void flushSave(latestDocRef.current, revisionRef.current)}
            style={tbBtnStyle}
          >
            Retry Save
          </button>
        </div>
      )}
      {!saveError && hasUnsaved && (
        <div style={{ position: "absolute", bottom: 10, right: 14, zIndex: 20, fontSize: 11, color: "var(--yellow)" }}>
          Saving…
        </div>
      )}
      {/* Floating Toolbar */}
      <div
        style={{
          position: "absolute",
          top: 12,
          left: "50%",
          transform: "translateX(-50%)",
          zIndex: 20,
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "6px 10px",
          borderRadius: 8,
          background: "var(--base)",
          border: "1px solid var(--overlay)",
          boxShadow: "0 6px 20px rgba(0,0,0,0.3)",
        }}
      >
        <button type="button" onClick={handleAddText} style={tbBtnStyle} title="Add Text Card">
          <Plus size={12} /> Text
        </button>
        <button type="button" onClick={() => setNotePickerOpen((v) => !v)} style={tbBtnStyle} title="Add Vault Note Card">
          <FileText size={12} /> Note
        </button>
        <button type="button" onClick={handleAddGroup} style={tbBtnStyle} title="Add Group">
          <Square size={12} /> Group
        </button>
        {selectedId && (
          <>
            <button
              type="button"
              onClick={() => setConnectFrom((c) => (c === selectedId ? null : selectedId))}
              style={{ ...tbBtnStyle, borderColor: connectFrom ? "var(--mauve)" : "var(--overlay)" }}
              title="Click another card to draw an arrow"
            >
              <Link2 size={12} /> {connectFrom ? "Pick target…" : "Connect"}
            </button>
            <button
              type="button"
              onClick={() => {
                mutate((prev) => deleteCanvasNode(prev, selectedId));
                setSelectedId(null);
              }}
              style={{ ...tbBtnStyle, color: "var(--red)" }}
              title="Delete selected card"
            >
              <Trash2 size={12} />
            </button>
          </>
        )}
        <span style={{ width: 1, height: 16, background: "var(--overlay)" }} />
        <button type="button" onClick={() => setZoom((z) => Math.max(0.35, Number((z - 0.15).toFixed(2))))} style={tbBtnStyle} title="Zoom Out">
          <ZoomOut size={12} />
        </button>
        <span style={{ fontSize: 11, color: "var(--muted)", minWidth: 36, textAlign: "center" }}>{Math.round(zoom * 100)}%</span>
        <button type="button" onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))} style={tbBtnStyle} title="Zoom In">
          <ZoomIn size={12} />
        </button>
        <button type="button" onClick={handleFit} style={tbBtnStyle} title="Reset View">
          <Maximize2 size={12} />
        </button>
      </div>

      {notePickerOpen && (
        <div
          style={{
            position: "absolute",
            top: 56,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 30,
            width: 300,
            maxHeight: 280,
            display: "flex",
            flexDirection: "column",
            background: "var(--base)",
            border: "1px solid var(--overlay)",
            borderRadius: 8,
            padding: 6,
            boxShadow: "0 10px 28px rgba(0,0,0,0.4)",
          }}
        >
          <input
            type="text"
            autoFocus
            value={notePickerQuery}
            onChange={(e) => setNotePickerQuery(e.target.value)}
            placeholder="Filter notes…"
            style={{
              width: "100%",
              padding: "5px 8px",
              marginBottom: 6,
              background: "var(--surface)",
              border: "1px solid var(--overlay)",
              borderRadius: 5,
              color: "var(--text)",
              fontSize: 12,
              boxSizing: "border-box",
            }}
          />
          <div style={{ overflowY: "auto", flex: 1 }}>
            {mdNotes.length === 0 ? (
              <div style={{ padding: "8px 6px", fontSize: 11, color: "var(--muted)", textAlign: "center" }}>
                No matching notes
              </div>
            ) : (
              mdNotes.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    setNotePickerQuery("");
                    handleAddFileNode(n.path);
                  }}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    padding: "6px 8px",
                    background: "transparent",
                    border: "none",
                    borderRadius: 5,
                    color: "var(--text)",
                    fontSize: 12,
                    cursor: "pointer",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={n.path}
                >
                  {n.title}
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Transformable Canvas Stage */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: "0 0",
          pointerEvents: "none",
        }}
      >
        {/* Edges SVG Layer */}
        <svg style={{ position: "absolute", overflow: "visible", width: 1, height: 1 }}>
          <defs>
            <marker id="grimoire-canvas-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">
              <path d="M0,0 L0,6 L7,3 z" fill="var(--mauve)" />
            </marker>
          </defs>
          {doc.edges.map((edge) => {
            const fromNode = nodeMap.get(edge.fromNode);
            const toNode = nodeMap.get(edge.toNode);
            if (!fromNode || !toNode) return null;
            const p1 = getNodeAnchor(fromNode, edge.fromSide ?? "right");
            const p2 = getNodeAnchor(toNode, edge.toSide ?? "left");
            return (
              <g key={edge.id} style={{ pointerEvents: "auto", cursor: "pointer" }} onDoubleClick={() => mutate((prev) => deleteCanvasEdge(prev, edge.id))}>
                <line
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke={edge.color || "var(--mauve)"}
                  strokeWidth={2}
                  markerEnd={edge.toEnd === "none" ? undefined : "url(#grimoire-canvas-arrow)"}
                />
              </g>
            );
          })}
        </svg>

        {/* Nodes */}
        {doc.nodes.map((node) => {
          const isSelected = selectedId === node.id;
          const isGroup = node.type === "group";
          return (
            <div
              key={node.id}
              onClick={(e) => {
                e.stopPropagation();
                handleNodeClick(node);
              }}
              onMouseDown={(e) => {
                const tag = (e.target as HTMLElement).tagName;
                if (tag === "TEXTAREA" || tag === "INPUT" || tag === "BUTTON" || tag === "A") return;
                e.stopPropagation();
                draggingRef.current = {
                  kind: "node",
                  nodeId: node.id,
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: node.x,
                  origY: node.y,
                };
              }}
              style={{
                position: "absolute",
                left: node.x,
                top: node.y,
                width: node.width,
                height: node.height,
                pointerEvents: "auto",
                borderRadius: 8,
                border: isSelected ? "2px solid var(--mauve)" : "1px solid var(--overlay)",
                background: isGroup ? "rgba(137, 180, 250, 0.06)" : "var(--base)",
                boxShadow: isGroup ? "none" : "0 4px 16px rgba(0,0,0,0.22)",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
                zIndex: isGroup ? 1 : 5,
                cursor: "grab",
              }}
            >
              {node.type === "group" && (
                <input
                  value={node.label ?? ""}
                  onChange={(e) => mutate((prev) => updateCanvasNode(prev, node.id, { label: e.target.value }))}
                  placeholder="Group label"
                  style={{
                    padding: "6px 10px",
                    background: "transparent",
                    border: "none",
                    fontSize: 12,
                    fontWeight: 600,
                    color: "var(--mauve)",
                  }}
                />
              )}

              {node.type === "text" && (
                <textarea
                  value={node.text}
                  onChange={(e) => mutate((prev) => updateCanvasNode(prev, node.id, { text: e.target.value }))}
                  style={{
                    flex: 1,
                    width: "100%",
                    resize: "none",
                    border: "none",
                    background: "transparent",
                    color: "var(--text)",
                    padding: 10,
                    fontSize: 12,
                    fontFamily: "inherit",
                  }}
                />
              )}

              {node.type === "file" && (
                <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (connectFrom) {
                        handleNodeClick(node);
                      } else {
                        navigateToNote(node.file);
                      }
                    }}
                    style={{
                      textAlign: "left",
                      background: "transparent",
                      border: "none",
                      padding: 0,
                      color: "var(--blue)",
                      fontWeight: 600,
                      fontSize: 13,
                      cursor: "pointer",
                    }}
                  >
                    📄 {node.file}
                  </button>
                  <div style={{ fontSize: 11, color: "var(--muted)", overflow: "hidden" }}>
                    {useStore.getState().noteMeta.get(node.file)?.snippet ?? "Click to open note"}
                  </div>
                </div>
              )}

              {node.type === "link" && (
                <div style={{ padding: 10, fontSize: 12, wordBreak: "break-all" }}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (connectFrom) {
                        handleNodeClick(node);
                      } else if (/^https?:\/\//i.test(node.url)) {
                        window.open(node.url, "_blank", "noopener,noreferrer");
                      }
                    }}
                    style={{
                      textAlign: "left",
                      background: "transparent",
                      border: "none",
                      padding: 0,
                      color: "var(--blue)",
                      cursor: /^https?:\/\//i.test(node.url) ? "pointer" : "default",
                      fontSize: 12,
                      wordBreak: "break-all",
                    }}
                    title={/^https?:\/\//i.test(node.url) ? `Open ${node.url}` : node.url}
                  >
                    🔗 {node.url}
                  </button>
                </div>
              )}

              {/* Bottom-right resize handle */}
              <div
                onMouseDown={(e) => {
                  e.stopPropagation();
                  draggingRef.current = {
                    kind: "resize",
                    nodeId: node.id,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: node.x,
                    origY: node.y,
                    origW: node.width,
                    origH: node.height,
                  };
                }}
                style={{
                  position: "absolute",
                  right: 2,
                  bottom: 2,
                  width: 12,
                  height: 12,
                  cursor: "nwse-resize",
                  borderRight: "2px solid var(--overlay)",
                  borderBottom: "2px solid var(--overlay)",
                }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

const tbBtnStyle: React.CSSProperties = {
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
};
