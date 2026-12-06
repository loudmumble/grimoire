import { useEffect, useRef, useCallback, useState } from "react";
import { X, ZoomIn, ZoomOut, RefreshCw } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { readNote } from "@/lib/vault";

interface GraphNode { id: string; title: string; x: number; y: number; vx: number; vy: number; starred: boolean; }
interface GraphEdge { source: string; target: string; }

function extractOutgoing(content: string): string[] {
  const links: string[] = [];
  const re = /\[\[([^\]#|]+)(?:[#|][^\]]+)?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) links.push(m[1].trim().toLowerCase());
  return [...new Set(links)];
}

function tick(nodes: GraphNode[], edges: GraphEdge[], cx: number, cy: number): boolean {
  const map = new Map(nodes.map((n) => [n.id, n]));
  let moving = false;

  // Repulsion: inverse-square for better spacing
  const kRepulsion = 200;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      let distSq = dx * dx + dy * dy;
      if (distSq === 0) {
        a.x += Math.random() - 0.5;
        a.y += Math.random() - 0.5;
        distSq = 1;
      }

      if (distSq > 160000) continue;

      const dist = Math.sqrt(distSq);
      const f = kRepulsion / (distSq + 200);
      const fx = (dx / dist) * f, fy = (dy / dist) * f;

      a.vx -= fx; a.vy -= fy;
      b.vx += fx; b.vy += fy;
    }
  }

  // Attraction: Spring force
  for (const e of edges) {
    const a = map.get(e.source), b = map.get(e.target);
    if (!a || !b) continue;
    const dx = b.x - a.x, dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const f = 0.2 * (dist - 60);
    const fx = (dx / dist) * f, fy = (dy / dist) * f;
    a.vx += fx; a.vy += fy;
    b.vx -= fx; b.vy -= fy;
  }

  // Centering & Damping
  for (const n of nodes) {
    n.vx += (cx - n.x) * 0.01;
    n.vy += (cy - n.y) * 0.01;

    n.vx *= 0.88;
    n.vy *= 0.88;

    const spd = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
    if (spd > 20) {
      n.vx = (n.vx / spd) * 20;
      n.vy = (n.vy / spd) * 20;
    }

    n.x += n.vx;
    n.y += n.vy;

    if (Math.abs(n.vx) > 0.05 || Math.abs(n.vy) > 0.05) moving = true;
  }
  return moving;
}

// ─── Canvas drawing ────────────────────────────────────────────────────────

const NODE_RADIUS = 6;
const STARRED_RADIUS = 9;
const HIT_RADIUS = 12; // larger hit area for easy clicking

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function drawGraph(
  ctx: CanvasRenderingContext2D,
  nodes: GraphNode[],
  edges: GraphEdge[],
  hovered: string | null,
  dimensions: { w: number; h: number },
  zoom: number,
) {
  const dpr = devicePixelRatio || 1;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, dimensions.w * dpr, dimensions.h * dpr);

  ctx.scale(dpr, dpr);
  ctx.translate(dimensions.w / 2, dimensions.h / 2);
  ctx.scale(zoom, zoom);

  const cOverlay = cssVar("--overlay") || "#313244";
  const cLavender = cssVar("--lavender") || "#b4befe";
  const cBlue = cssVar("--blue") || "#89b4fa";
  const cYellow = cssVar("--yellow") || "#f9e2af";
  const cMauve = cssVar("--mauve") || "#cba6f7";
  const cText = cssVar("--text") || "#cdd6f4";
  const cSurface = cssVar("--surface") || "#181825";

  let conn: Set<string> | null = null;
  if (hovered) {
    conn = new Set<string>();
    conn.add(hovered);
    for (const e of edges) {
      if (e.source === hovered) conn.add(e.target);
      if (e.target === hovered) conn.add(e.source);
    }
  }

  const nodeById = new Map(nodes.map((n) => [n.id, n] as const));

  // ── Draw edges ──
  ctx.lineCap = "round";
  for (const e of edges) {
    const src = nodeById.get(e.source);
    const tgt = nodeById.get(e.target);
    if (!src || !tgt) continue;

    const hl = conn ? (conn.has(e.source) && conn.has(e.target)) : false;

    ctx.beginPath();
    ctx.moveTo(src.x, src.y);
    ctx.lineTo(tgt.x, tgt.y);
    ctx.strokeStyle = hl ? cLavender : cOverlay;
    ctx.lineWidth = hl ? 1.5 : 1;
    ctx.globalAlpha = hovered && !hl ? 0.15 : 0.6;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // ── Draw nodes ──
  for (const n of nodes) {
    const isHov = n.id === hovered;
    const isConn = conn ? conn.has(n.id) : false;
    const dim = hovered && !isHov && !isConn;
    const r = n.starred ? STARRED_RADIUS : NODE_RADIUS;

    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.globalAlpha = dim ? 0.25 : 1;

    ctx.fillStyle = n.starred ? cYellow : isHov ? cMauve : isConn ? cLavender : cBlue;
    ctx.fill();

    ctx.strokeStyle = cSurface;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.globalAlpha = 1;

    if (isHov || isConn || n.starred) {
      ctx.fillStyle = cText;
      ctx.font = "10px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      const label = n.title.length > 24 ? n.title.slice(0, 22) + "…" : n.title;
      ctx.fillText(label, n.x, n.y - r - 3);
    }
  }
}

// ─── Hit testing ────────────────────────────────────────────────────────────

function hitNode(
  clientX: number,
  clientY: number,
  canvas: HTMLCanvasElement,
  nodes: GraphNode[],
  dimensions: { w: number; h: number },
  zoom: number,
): GraphNode | null {
  const rect = canvas.getBoundingClientRect();
  const mouseX = clientX - rect.left;
  const mouseY = clientY - rect.top;

  const gx = (mouseX - dimensions.w / 2) / zoom;
  const gy = (mouseY - dimensions.h / 2) / zoom;

  let best: GraphNode | null = null;
  let bestDist = HIT_RADIUS * HIT_RADIUS;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    const dx = n.x - gx;
    const dy = n.y - gy;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestDist) {
      bestDist = d2;
      best = n;
    }
  }
  return best;
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function GraphView() {
  const { notes, starredNoteIds, openNoteRespectingSetting, setGraphViewOpen, defaultAttachmentFolder, graphNodeLimit } = useStore(useShallow((s) => ({
    notes: s.notes,
    starredNoteIds: s.starredNoteIds,
    openNoteRespectingSetting: s.openNoteRespectingSetting,
    setGraphViewOpen: s.setGraphViewOpen,
    defaultAttachmentFolder: s.defaultAttachmentFolder,
    graphNodeLimit: s.graphNodeLimit,
  })));

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodesRef = useRef<GraphNode[]>([]);
  const edgesRef = useRef<GraphEdge[]>([]);
  const rafRef = useRef(0);
  const simRef = useRef<{ cancel: () => void } | null>(null);

  const [zoom, setZoom] = useState(() => {
    if (notes.length > 300) return 0.25;
    if (notes.length > 100) return 0.5;
    return 0.8;
  });
  const [dimensions, setDimensions] = useState({ w: 800, h: 600 });
  const [hovered, setHovered] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [counts, setCounts] = useState({ notes: 0, links: 0 });
  const dragOffRef = useRef({ x: 0, y: 0 });
  const dragStartRef = useRef({ x: 0, y: 0 });
  const didDragRef = useRef(false);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // Close on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setGraphViewOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setGraphViewOpen]);

  // ── Resize observer ──
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      setDimensions({ w: width, h: height });
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = devicePixelRatio || 1;
    canvas.width = dimensions.w * dpr;
    canvas.height = dimensions.h * dpr;
    canvas.style.width = dimensions.w + "px";
    canvas.style.height = dimensions.h + "px";
  }, [dimensions]);

  // ── Drawing loop ──
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawGraph(ctx, nodesRef.current, edgesRef.current, hovered, dimensions, zoomRef.current);
  }, [hovered, dimensions]);

  useEffect(() => { draw(); }, [draw, zoom]);

  // ── Build graph ──
  const buildGraph = useCallback(() => {
    const titleMap = new Map(notes.map((n) => [n.title.toLowerCase(), n.id]));
    const store = useStore.getState();
    const contentLookup = (id: string) => store.noteContent.get(id) ?? notes.find((n) => n.id === id)?.content ?? "";

    const isAttachment = (path: string) => {
      if (!defaultAttachmentFolder) return false;
      return path === defaultAttachmentFolder || path.startsWith(defaultAttachmentFolder + "/");
    };

    const graphNotes = notes
      .filter((n) => !isAttachment(n.path))
      .sort((a, b) => {
        const aStarred = starredNoteIds.includes(a.id) ? 1 : 0;
        const bStarred = starredNoteIds.includes(b.id) ? 1 : 0;
        if (aStarred !== bStarred) return bStarred - aStarred;
        return b.updatedAt - a.updatedAt;
      })
      .slice(0, graphNodeLimit);

    const nodeIds = new Set(graphNotes.map((n) => n.id));
    nodesRef.current = graphNotes.map((n) => ({
      id: n.id,
      title: n.title,
      x: (Math.random() - 0.5) * 200,
      y: (Math.random() - 0.5) * 200,
      vx: 0, vy: 0,
      starred: starredNoteIds.includes(n.id),
    }));

    const seen = new Set<string>();
    const edges: GraphEdge[] = [];
    for (const n of graphNotes) {
      const content = contentLookup(n.id);
      if (!content) continue;
      for (const t of extractOutgoing(content)) {
        const tid = titleMap.get(t);
        if (!tid || tid === n.id || !nodeIds.has(tid)) continue;
        const key = [n.id, tid].sort().join("--");
        if (!seen.has(key)) {
          seen.add(key);
          edges.push({ source: n.id, target: tid });
        }
      }
    }
    edgesRef.current = edges;
    setCounts({ notes: nodesRef.current.length, links: edges.length });
  }, [notes, starredNoteIds, defaultAttachmentFolder, graphNodeLimit]);

  // ── Physics simulation ──
  const startSim = useCallback(() => {
    simRef.current?.cancel();
    cancelAnimationFrame(rafRef.current);

    const sim = { cancelled: false };
    simRef.current = { cancel: () => { sim.cancelled = true; } };
    let steps = 2000;

    function step() {
      if (sim.cancelled) return;
      const moving = tick(nodesRef.current, edgesRef.current, 0, 0);
  const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) drawGraph(ctx, nodesRef.current, edgesRef.current, null, dimensions, zoomRef.current);
      }
      steps--;
      if (moving && steps > 0) {
        rafRef.current = requestAnimationFrame(step);
      }
    }
    rafRef.current = requestAnimationFrame(step);
  }, [dimensions]);

  // ── On mount: build + simulate, async load content ──
  const initialLoadRef = useRef(false);
  useEffect(() => {
    if (initialLoadRef.current) return;
    initialLoadRef.current = true;

    let cancelled = false;
    buildGraph();
    startSim();

    (async () => {
      const store = useStore.getState();
      const vaultPath = store.vaultPath;
      if (!vaultPath) return;

      const isAttachment = (path: string) => {
        if (!defaultAttachmentFolder) return false;
        return path === defaultAttachmentFolder || path.startsWith(defaultAttachmentFolder + "/");
      };

      const topNotes = notes
        .filter((n) => !isAttachment(n.path))
        .sort((a, b) => {
          const aStarred = starredNoteIds.includes(a.id) ? 1 : 0;
          const bStarred = starredNoteIds.includes(b.id) ? 1 : 0;
          if (aStarred !== bStarred) return bStarred - aStarred;
          return b.updatedAt - a.updatedAt;
        })
        .slice(0, graphNodeLimit);

      const unloaded = topNotes.filter((n) => !n.content && !store.loadedNoteIds.has(n.id));
      if (unloaded.length > 0) {
        const BATCH_SIZE = 100;
        let processed = 0;
        for (let i = 0; i < unloaded.length && !cancelled; i += BATCH_SIZE) {
          const batch = unloaded.slice(i, i + BATCH_SIZE);
          const results = await Promise.allSettled(
            batch.map(async (n) => ({ id: n.id, content: await readNote(vaultPath, n.path) })),
          );
          if (cancelled) return;
          const updates = results
            .filter((r): r is PromiseFulfilledResult<{ id: string; content: string }> => r.status === "fulfilled")
            .map((r) => r.value);

          if (updates.length > 0) {
            useStore.setState((st) => {
              const updateMap = new Map(st.noteContent);
              updates.forEach((u) => updateMap.set(u.id, u.content));
              return {
                noteContent: updateMap,
                loadedNoteIds: new Set([...st.loadedNoteIds, ...updates.map((u) => u.id)]),
              };
            });
            processed += updates.length;
            if (processed >= 500) {
              buildGraph();
  setHovered(null);
              startSim();
              processed = 0;
            }
          }
        }
      }
      if (!cancelled) {
        buildGraph();
        startSim();
      }
    })();

    return () => {
      cancelled = true;
      simRef.current?.cancel();
      cancelAnimationFrame(rafRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Mouse / wheel handlers (on canvas) ──

  const getGraphCoords = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return { x: 0, y: 0 };
      const rect = canvas.getBoundingClientRect();
      const mouseX = clientX - rect.left;
      const mouseY = clientY - rect.top;
      return {
        x: (mouseX - dimensions.w / 2) / zoom,
        y: (mouseY - dimensions.h / 2) / zoom,
      };
    },
    [dimensions, zoom],
  );

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      const node = hitNode(e.clientX, e.clientY, canvasRef.current!, nodesRef.current, dimensions, zoom);
      if (node) {
        e.stopPropagation();
        const g = getGraphCoords(e.clientX, e.clientY);
        dragOffRef.current = { x: g.x - node.x, y: g.y - node.y };
        dragStartRef.current = { x: e.clientX, y: e.clientY };
        didDragRef.current = false;
        setDragging(node.id);
      }
    },
    [dimensions, zoom, getGraphCoords],
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      if (dragging) {
        const node = nodesRef.current.find((n) => n.id === dragging);
        if (!node) return;
        const dist = Math.hypot(e.clientX - dragStartRef.current.x, e.clientY - dragStartRef.current.y);
        if (dist > 4) didDragRef.current = true;
        const g = getGraphCoords(e.clientX, e.clientY);
        node.x = g.x - dragOffRef.current.x;
        node.y = g.y - dragOffRef.current.y;
        node.vx = 0; node.vy = 0;
        draw();
        return;
      }

      const hit = hitNode(e.clientX, e.clientY, canvas, nodesRef.current, dimensions, zoom);
      setHovered(hit?.id ?? null);
      canvas.style.cursor = hit ? "pointer" : "default";
    },
    [dragging, dimensions, zoom, getGraphCoords, draw],
  );

  const handleMouseUp = useCallback(() => {
    if (dragging) {
      setDragging(null);
      startSim();
    }
  }, [dragging, startSim]);

  const handleMouseLeave = useCallback(() => {
    setHovered(null);
    if (dragging) {
      setDragging(null);
      startSim();
    }
  }, [dragging, startSim]);

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      if (didDragRef.current) {
        didDragRef.current = false;
        return;
      }
      if (dragging) return;
      const node = hitNode(e.clientX, e.clientY, canvasRef.current!, nodesRef.current, dimensions, zoom);
      if (node) {
        openNoteRespectingSetting(node.id);
        setGraphViewOpen(false);
      }
    },
    [dragging, dimensions, zoom, openNoteRespectingSetting, setGraphViewOpen],
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? 0.9 : 1.1;
      setZoom((z) => {
        const next = z * delta;
        return Math.min(Math.max(next, 0.05), 8);
      });
    },
    [],
  );

  // ── Render ──

  return (
    <div style={S.overlay} onClick={() => setGraphViewOpen(false)}>
      <div style={S.panel} onClick={(e) => e.stopPropagation()}>
        <div style={S.header}>
          <span style={S.title}>Graph View</span>
          <div style={S.headerActions}>
            <span style={S.stat}>
              {counts.notes} notes · {counts.links} links
            </span>
            <button
              style={S.iconBtn}
              onClick={() => {
                buildGraph();
                setHovered(null);
                startSim();
              }}
              title="Reset"
            >
              <RefreshCw size={13} />
            </button>
            <button
              style={S.iconBtn}
              onClick={() => setZoom((z) => Math.min(z * 1.3, 8))}
              title="Zoom in"
            >
              <ZoomIn size={13} />
            </button>
            <button
              style={S.iconBtn}
              onClick={() => setZoom((z) => Math.max(z / 1.3, 0.05))}
              title="Zoom out"
            >
              <ZoomOut size={13} />
            </button>
            <button style={S.iconBtn} onClick={() => setGraphViewOpen(false)} title="Close">
              <X size={13} />
            </button>
          </div>
        </div>

        <div ref={containerRef} style={S.canvasWrap}>
          <canvas
            ref={canvasRef}
            style={{ width: "100%", height: "100%", display: "block" }}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseLeave}
            onClick={handleClick}
            onWheel={handleWheel}
          />
        </div>

        <div style={S.legend}>
          <span style={S.li}>
            <span style={{ ...S.dot, background: "var(--blue)" }} /> Note
          </span>
          <span style={S.li}>
            <span style={{ ...S.dot, background: "var(--yellow)" }} /> Starred
          </span>
          <span style={S.li}>
            <span style={{ ...S.dot, background: "var(--mauve)" }} /> Hovered
          </span>
          <span style={{ ...S.li, color: "var(--muted)", marginLeft: "auto" }}>
            Drag · Click to open
          </span>
        </div>
      </div>
    </div>
  );
}

const S: Record<string, React.CSSProperties> = {
  overlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(0,0,0,0.6)",
    zIndex: 1000,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  panel: {
    width: "min(90vw, 920px)",
    height: "min(85vh, 680px)",
    background: "var(--surface)",
    border: "1px solid var(--overlay)",
    borderRadius: 12,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    boxShadow: "0 24px 60px rgba(0,0,0,0.6)",
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "10px 14px",
    borderBottom: "1px solid var(--overlay)",
  },
  title: { fontSize: 13, fontWeight: 600, color: "var(--text)" },
  stat: { fontSize: 11, color: "var(--muted)", marginRight: 4 },
  headerActions: { display: "flex", alignItems: "center", gap: 4, marginLeft: "auto" },
  iconBtn: {
    display: "flex",
    alignItems: "center",
    color: "var(--subtle)",
    cursor: "pointer",
    padding: 4,
    borderRadius: 4,
  },
  canvasWrap: {
    flex: 1,
    background: "var(--bg)",
    overflow: "hidden",
    position: "relative",
  },
  legend: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    padding: "6px 14px",
    borderTop: "1px solid var(--overlay)",
    fontSize: 10,
    color: "var(--subtext)",
  },
  li: { display: "flex", alignItems: "center", gap: 4 },
  dot: { width: 8, height: 8, borderRadius: "50%", display: "inline-block" },
};
