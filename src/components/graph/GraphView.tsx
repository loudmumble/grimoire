import { useEffect, useRef, useCallback, useState } from "react";
import { X, ZoomIn, ZoomOut, RefreshCw, Maximize2, Search, Eye, EyeOff, Focus } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { readNote } from "@/lib/vault";
import { extractNoteMeta, type NoteMeta } from "@/lib/noteMeta";
import { refreshVaultMeta } from "@/lib/liveContent";
import { isMarkdownFile } from "@/lib/fileTypes";
import {
  buildVaultGraph,
  createSimState,
  stepSimulation,
  warmUpSimulation,
  computeFitTransform,
  nodeRadius,
  type GraphNode,
  type GraphEdge,
  type SimState,
} from "@/lib/graph";

// ─── Canvas drawing ────────────────────────────────────────────────────────

const HIT_PAD = 7;

function cssVar(name: string, fallback: string): string {
  const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}

interface DrawParams {
  nodes: GraphNode[];
  edges: GraphEdge[];
  hovered: string | null;
  searchQuery: string;
  dimensions: { w: number; h: number };
  pan: { x: number; y: number };
  zoom: number;
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  targetRadius: number,
  headLen: number,
) {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const dist = Math.hypot(dx, dy);
  if (dist <= targetRadius + headLen + 2) return;
  const ux = dx / dist;
  const uy = dy / dist;
  const tipX = toX - ux * (targetRadius + 2.5);
  const tipY = toY - uy * (targetRadius + 2.5);
  const backX = tipX - ux * headLen;
  const backY = tipY - uy * headLen;
  const perpX = -uy * (headLen * 0.48);
  const perpY = ux * (headLen * 0.48);

  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(backX + perpX, backY + perpY);
  ctx.lineTo(backX - perpX, backY - perpY);
  ctx.closePath();
  ctx.fill();
}

function drawGraph(ctx: CanvasRenderingContext2D, params: DrawParams) {
  const { nodes, edges, hovered, searchQuery, dimensions, pan, zoom } = params;
  const dpr = devicePixelRatio || 1;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, dimensions.w * dpr, dimensions.h * dpr);

  const cEdge = cssVar("--subtle", "#6c7086");
  const cMuted = cssVar("--muted", "#585b70");
  const cLavender = cssVar("--lavender", "#b4befe");
  const cBlue = cssVar("--blue", "#89b4fa");
  const cSapphire = cssVar("--sapphire", "#74c7ec");
  const cGreen = cssVar("--green", "#a6e3a1");
  const cYellow = cssVar("--yellow", "#f9e2af");
  const cPeach = cssVar("--peach", "#fab387");
  const cMauve = cssVar("--mauve", "#cba6f7");
  const cText = cssVar("--text", "#cdd6f4");
  const cSurface = cssVar("--surface", "#181825");

  const query = searchQuery.trim().toLowerCase();
  const searchMatches = query
    ? new Set(
        nodes
          .filter((n) => n.title.toLowerCase().includes(query) || n.path.toLowerCase().includes(query))
          .map((n) => n.id),
      )
    : null;

  let conn: Set<string> | null = null;
  if (hovered) {
    conn = new Set<string>([hovered]);
    for (const e of edges) {
      if (e.source === hovered) conn.add(e.target);
      if (e.target === hovered) conn.add(e.source);
    }
  }

  const nodeById = new Map(nodes.map((n) => [n.id, n] as const));

  // World-space transform for edges and nodes
  ctx.scale(dpr, dpr);
  ctx.translate(dimensions.w / 2 + pan.x, dimensions.h / 2 + pan.y);
  ctx.scale(zoom, zoom);

  const baseLineWidth = Math.max(0.75, Math.min(1.6, 1.15 / Math.sqrt(zoom)));
  const hlLineWidth = Math.max(1.2, Math.min(2.6, 1.9 / Math.sqrt(zoom)));
  const arrowLen = Math.max(5.5, Math.min(10, 7.5 / Math.sqrt(zoom)));

  // ── Draw edges ──
  ctx.lineCap = "round";
  for (const e of edges) {
    const src = nodeById.get(e.source);
    const tgt = nodeById.get(e.target);
    if (!src || !tgt) continue;

    const hlHover = hovered ? e.source === hovered || e.target === hovered : false;
    const hlSearch = searchMatches ? searchMatches.has(e.source) && searchMatches.has(e.target) : false;
    const hl = hlHover || hlSearch;
    const dim = (hovered !== null && !hlHover) || (searchMatches !== null && !hlSearch && !hlHover);

    ctx.beginPath();
    ctx.moveTo(src.x, src.y);
    ctx.lineTo(tgt.x, tgt.y);
    ctx.strokeStyle = hlHover ? cLavender : hlSearch ? cPeach : cEdge;
    ctx.lineWidth = hl ? hlLineWidth : baseLineWidth;
    ctx.globalAlpha = dim ? 0.08 : hl ? 0.88 : 0.44;
    ctx.stroke();

    // Show link direction on hover
    if (hlHover) {
      ctx.fillStyle = cLavender;
      ctx.globalAlpha = 0.92;
      drawArrowHead(ctx, src.x, src.y, tgt.x, tgt.y, nodeRadius(tgt), arrowLen);
      if (e.bidirectional) {
        drawArrowHead(ctx, tgt.x, tgt.y, src.x, src.y, nodeRadius(src), arrowLen);
      }
    }
  }
  ctx.globalAlpha = 1;

  // ── Draw nodes (orphans first, hubs & highlighted nodes on top) ──
  const orderedNodes = [...nodes].sort((a, b) => {
    const aTop = a.id === hovered ? 3 : a.isActive ? 2 : a.degree > 0 ? 1 : 0;
    const bTop = b.id === hovered ? 3 : b.isActive ? 2 : b.degree > 0 ? 1 : 0;
    if (aTop !== bTop) return aTop - bTop;
    return a.degree - b.degree;
  });

  for (const n of orderedNodes) {
    const isHov = n.id === hovered;
    const isConn = conn ? conn.has(n.id) : false;
    const isSearchHit = searchMatches ? searchMatches.has(n.id) : false;
    const dim =
      (hovered !== null && !isHov && !isConn) ||
      (searchMatches !== null && !isSearchHit && !isHov);
    const r = nodeRadius(n);

    // Halo ring for hovered, active, or search-matched nodes
    if ((isHov || n.isActive || isSearchHit) && !dim) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 4 / Math.sqrt(zoom), 0, Math.PI * 2);
      ctx.fillStyle = isHov ? cMauve : isSearchHit ? cPeach : cGreen;
      ctx.globalAlpha = 0.24;
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.globalAlpha = dim ? 0.16 : n.degree === 0 && !isHov && !n.isActive && !n.starred && !isSearchHit ? 0.6 : 1;

    if (isHov) ctx.fillStyle = cMauve;
    else if (isSearchHit) ctx.fillStyle = cPeach;
    else if (n.isActive) ctx.fillStyle = cGreen;
    else if (n.starred) ctx.fillStyle = cYellow;
    else if (isConn) ctx.fillStyle = cLavender;
    else if (n.degree >= 6) ctx.fillStyle = cSapphire;
    else if (n.degree > 0) ctx.fillStyle = cBlue;
    else ctx.fillStyle = cMuted;
    ctx.fill();

    ctx.strokeStyle = cSurface;
    ctx.lineWidth = Math.max(0.9, 1.35 / Math.sqrt(zoom));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // ── Draw crisp screen-space labels with collision culling ──
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const labelCandidates: Array<{ node: GraphNode; priority: number; always?: boolean }> = [];
  for (const n of nodes) {
    const isHov = n.id === hovered;
    const isConn = conn ? conn.has(n.id) : false;
    const isSearchHit = searchMatches ? searchMatches.has(n.id) : false;

    if (isHov) {
      labelCandidates.push({ node: n, priority: 1000, always: true });
    } else if (isSearchHit) {
      labelCandidates.push({ node: n, priority: 900 + n.degree });
    } else if (isConn) {
      labelCandidates.push({ node: n, priority: 800 + n.degree });
    } else if (hovered === null && searchMatches === null) {
      if (n.isActive) {
        labelCandidates.push({ node: n, priority: 750 });
      } else if (n.starred) {
        labelCandidates.push({ node: n, priority: 700 + n.degree });
      } else if (n.degree >= 4) {
        labelCandidates.push({ node: n, priority: 500 + n.degree });
      } else if (n.degree > 0 && zoom >= 0.65) {
        labelCandidates.push({ node: n, priority: 200 + n.degree });
      } else if (n.degree === 0 && zoom >= 1.15) {
        labelCandidates.push({ node: n, priority: 50 });
      }
    }
  }

  labelCandidates.sort((a, b) => b.priority - a.priority);

  const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";

  for (const { node: n, always } of labelCandidates) {
    const sx = dimensions.w / 2 + pan.x + n.x * zoom;
    const sy = dimensions.h / 2 + pan.y + n.y * zoom;
    if (sx < -80 || sx > dimensions.w + 80 || sy < -30 || sy > dimensions.h + 30) continue;

    const screenR = nodeRadius(n) * zoom;
    const isHov = n.id === hovered;
    const fontSize = isHov ? 11.5 : 10.5;
    ctx.font = `${isHov || n.isActive || n.degree >= 6 ? 600 : 400} ${fontSize}px sans-serif`;

    const maxChars = isHov ? 36 : 24;
    const label = n.title.length > maxChars ? n.title.slice(0, maxChars - 1) + "…" : n.title;
    const textW = ctx.measureText(label).width;
    const padX = 4;
    const labelY = sy - screenR - 4;
    const box = {
      x1: sx - textW / 2 - padX,
      y1: labelY - fontSize - 2,
      x2: sx + textW / 2 + padX,
      y2: labelY + 2,
    };

    if (!always) {
      let collides = false;
      for (const p of placed) {
        if (box.x1 < p.x2 && box.x2 > p.x1 && box.y1 < p.y2 && box.y2 > p.y1) {
          collides = true;
          break;
        }
      }
      if (collides) continue;
    }
    placed.push(box);

    if (isHov) {
      ctx.fillStyle = cSurface;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.roundRect(box.x1 - 2, box.y1 - 1, box.x2 - box.x1 + 4, box.y2 - box.y1 + 2, 4);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.fillStyle = cText;
    ctx.globalAlpha = isHov || n.isActive || (conn && conn.has(n.id)) ? 1 : 0.85;
    ctx.fillText(label, sx, labelY);
  }

  ctx.restore();
}

// ─── Hit testing ────────────────────────────────────────────────────────────

function screenToWorld(
  clientX: number,
  clientY: number,
  canvas: HTMLCanvasElement,
  dimensions: { w: number; h: number },
  pan: { x: number; y: number },
  zoom: number,
): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const mx = clientX - rect.left;
  const my = clientY - rect.top;
  return {
    x: (mx - dimensions.w / 2 - pan.x) / zoom,
    y: (my - dimensions.h / 2 - pan.y) / zoom,
  };
}

function hitNode(
  clientX: number,
  clientY: number,
  canvas: HTMLCanvasElement,
  nodes: GraphNode[],
  dimensions: { w: number; h: number },
  pan: { x: number; y: number },
  zoom: number,
): GraphNode | null {
  const { x: gx, y: gy } = screenToWorld(clientX, clientY, canvas, dimensions, pan, zoom);
  const padWorld = HIT_PAD / Math.max(zoom, 0.25);

  let best: GraphNode | null = null;
  let bestDist = Infinity;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    const hitR = nodeRadius(n) + padWorld;
    const dx = n.x - gx;
    const dy = n.y - gy;
    const d2 = dx * dx + dy * dy;
    if (d2 <= hitR * hitR && d2 < bestDist) {
      bestDist = d2;
      best = n;
    }
  }
  return best;
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function GraphView() {
  const {
    notes,
    noteMeta,
    noteContent,
    starredNoteIds,
    activeNoteId,
    activeTabId,
    vaultPath,
    openNoteRespectingSetting,
    setGraphViewOpen,
    defaultAttachmentFolder,
    graphNodeLimit,
  } = useStore(
    useShallow((s) => ({
      notes: s.notes,
      noteMeta: s.noteMeta,
      noteContent: s.noteContent,
      starredNoteIds: s.starredNoteIds,
      activeNoteId: s.activeNoteId,
      activeTabId: s.activeTabId,
      vaultPath: s.vaultPath,
      openNoteRespectingSetting: s.openNoteRespectingSetting,
      setGraphViewOpen: s.setGraphViewOpen,
      defaultAttachmentFolder: s.defaultAttachmentFolder,
      graphNodeLimit: s.graphNodeLimit,
    })),
  );

  const currentNoteId = activeTabId ?? activeNoteId;

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodesRef = useRef<GraphNode[]>([]);
  const edgesRef = useRef<GraphEdge[]>([]);
  const simStateRef = useRef<SimState>(createSimState(0));
  const rafRef = useRef(0);
  const simCancelRef = useRef<{ cancel: () => void } | null>(null);

  const [dimensions, setDimensions] = useState({ w: 800, h: 600 });
  const [zoom, setZoom] = useState(0.85);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hovered, setHovered] = useState<string | null>(null);
  const [showOrphans, setShowOrphans] = useState(true);
  const [localMode, setLocalMode] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [scanning, setScanning] = useState(false);
  const [counts, setCounts] = useState({
    notes: 0,
    links: 0,
    orphans: 0,
    clusters: 0,
  });

  // Live refs so rAF & pointer handlers never capture stale values
  const dimensionsRef = useRef(dimensions);
  dimensionsRef.current = dimensions;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;
  const hoveredRef = useRef(hovered);
  hoveredRef.current = hovered;
  const searchRef = useRef(searchQuery);
  searchRef.current = searchQuery;

  const draggingNodeRef = useRef<string | null>(null);
  const panningRef = useRef(false);
  const dragOffRef = useRef({ x: 0, y: 0 });
  const dragStartRef = useRef({ x: 0, y: 0 });
  const panStartRef = useRef({ x: 0, y: 0 });
  const didDragRef = useRef(false);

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

  const hasInitialFitRef = useRef(false);

  // ── Resize observer ──
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      if (width > 0 && height > 0) {
        dimensionsRef.current = { w: width, h: height };
        setDimensions({ w: width, h: height });
        if (!hasInitialFitRef.current && nodesRef.current.length > 0) {
          hasInitialFitRef.current = true;
          const fit = computeFitTransform(nodesRef.current, width, height);
          panRef.current = { x: fit.panX, y: fit.panY };
          zoomRef.current = fit.zoom;
          setPan({ x: fit.panX, y: fit.panY });
          setZoom(fit.zoom);
        }
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // ── Drawing helper ──
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawGraph(ctx, {
      nodes: nodesRef.current,
      edges: edgesRef.current,
      hovered: hoveredRef.current,
      searchQuery: searchRef.current,
      dimensions: dimensionsRef.current,
      pan: panRef.current,
      zoom: zoomRef.current,
    });
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = devicePixelRatio || 1;
    canvas.width = dimensions.w * dpr;
    canvas.height = dimensions.h * dpr;
    canvas.style.width = dimensions.w + "px";
    canvas.style.height = dimensions.h + "px";
    draw();
  }, [dimensions, draw]);

  useEffect(() => {
    draw();
  }, [draw, zoom, pan, hovered, searchQuery]);

  // ── Physics loop ──
  const startSim = useCallback(
    (reheatAlpha?: number) => {
      simCancelRef.current?.cancel();
      cancelAnimationFrame(rafRef.current);

      if (reheatAlpha !== undefined) {
        simStateRef.current.alpha = Math.max(simStateRef.current.alpha, reheatAlpha);
      }

      const sim = { cancelled: false };
      simCancelRef.current = { cancel: () => { sim.cancelled = true; } };
      let maxFrames = 600;

      const step = () => {
        if (sim.cancelled) return;
        const moving = stepSimulation(nodesRef.current, edgesRef.current, simStateRef.current);
        draw();
        maxFrames--;
        if (moving && maxFrames > 0) {
          rafRef.current = requestAnimationFrame(step);
        }
      };
      rafRef.current = requestAnimationFrame(step);
    },
    [draw],
  );

  // ── Fit camera to current graph ──
  const fitView = useCallback(() => {
    const dims = dimensionsRef.current;
    const fit = computeFitTransform(nodesRef.current, dims.w, dims.h);
    panRef.current = { x: fit.panX, y: fit.panY };
    zoomRef.current = fit.zoom;
    setPan({ x: fit.panX, y: fit.panY });
    setZoom(fit.zoom);
  }, []);

  // ── Build graph from noteMeta + live noteContent ──
  const buildAndLayout = useCallback(
    (extraMeta?: Map<string, NoteMeta>) => {
      const store = useStore.getState();
      const mergedMeta = extraMeta ? new Map([...store.noteMeta, ...extraMeta]) : store.noteMeta;
      const built = buildVaultGraph({
        notes: store.notes,
        noteMeta: mergedMeta,
        noteContent: store.noteContent,
        starredNoteIds: store.starredNoteIds,
        activeNoteId: currentNoteId,
        defaultAttachmentFolder: store.defaultAttachmentFolder,
        graphNodeLimit: store.graphNodeLimit,
        showOrphans,
        localCenterId: localMode ? currentNoteId : null,
        localDepth: 2,
      });

      nodesRef.current = built.nodes;
      edgesRef.current = built.edges;
      simStateRef.current = createSimState(built.linkedRadius);

      // Run a fast warm-up burst so frame 1 is already unfolded into real clusters
      warmUpSimulation(built.nodes, built.edges, simStateRef.current, 45);

      const dims = dimensionsRef.current;
      const fit = computeFitTransform(built.nodes, dims.w, dims.h);
      panRef.current = { x: fit.panX, y: fit.panY };
      zoomRef.current = fit.zoom;
      setPan({ x: fit.panX, y: fit.panY });
      setZoom(fit.zoom);

      const linkedClusters = new Set(built.nodes.filter((n) => n.degree > 0).map((n) => n.componentId)).size;
      setCounts({
        notes: built.nodes.length,
        links: built.edges.length,
        orphans: built.orphanCount,
        clusters: linkedClusters,
      });

      draw();
      startSim();
    },
    [currentNoteId, showOrphans, localMode, draw, startSim],
  );

  // Rebuild whenever vault notes, noteMeta, noteContent, filters, or settings change
  useEffect(() => {
    buildAndLayout();
    return () => {
      simCancelRef.current?.cancel();
      cancelAnimationFrame(rafRef.current);
    };
  }, [buildAndLayout, notes, noteMeta, noteContent, starredNoteIds, defaultAttachmentFolder, graphNodeLimit]);

  // Ensure vault metadata is scanned if GraphView is opened before startup scan completes
  useEffect(() => {
    if (!vaultPath) return;
    const store = useStore.getState();
    const mdNotes = store.notes.filter((n) => isMarkdownFile(n.path));
    const missingMeta = mdNotes.filter((n) => !store.noteMeta.has(n.id) && !store.noteContent.has(n.id) && !n.content);
    if (missingMeta.length === 0) return;

    let cancelled = false;
    setScanning(true);
    refreshVaultMeta(vaultPath)
      .catch(async () => {
        // Fallback when scan_vault_meta IPC isn't available: extract NoteMeta
        // directly without bloating store.noteContent with raw text.
        const fallbackMeta = new Map<string, NoteMeta>();
        const BATCH = 60;
        for (let i = 0; i < missingMeta.length && !cancelled; i += BATCH) {
          const slice = missingMeta.slice(i, i + BATCH);
          const res = await Promise.allSettled(
            slice.map(async (n) => ({ id: n.id, text: await readNote(vaultPath, n.path) })),
          );
          for (const r of res) {
            if (r.status === "fulfilled") {
              fallbackMeta.set(r.value.id, extractNoteMeta(r.value.text));
            }
          }
        }
        if (!cancelled && fallbackMeta.size > 0) {
          buildAndLayout(fallbackMeta);
        }
      })
      .finally(() => {
        if (!cancelled) setScanning(false);
      });

    return () => {
      cancelled = true;
    };
  }, [vaultPath, buildAndLayout]);

  // ── Pointer & wheel interaction ──

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const node = hitNode(e.clientX, e.clientY, canvas, nodesRef.current, dimensionsRef.current, panRef.current, zoomRef.current);
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    didDragRef.current = false;

    if (node) {
      e.stopPropagation();
      const g = screenToWorld(e.clientX, e.clientY, canvas, dimensionsRef.current, panRef.current, zoomRef.current);
      dragOffRef.current = { x: g.x - node.x, y: g.y - node.y };
      draggingNodeRef.current = node.id;
      node.fixed = true;
      canvas.style.cursor = "grabbing";
    } else {
      panningRef.current = true;
      panStartRef.current = { ...panRef.current };
      canvas.style.cursor = "grabbing";
    }
  }, []);

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      if (draggingNodeRef.current) {
        const node = nodesRef.current.find((n) => n.id === draggingNodeRef.current);
        if (!node) return;
        if (Math.hypot(e.clientX - dragStartRef.current.x, e.clientY - dragStartRef.current.y) > 4) {
          didDragRef.current = true;
        }
        const g = screenToWorld(e.clientX, e.clientY, canvas, dimensionsRef.current, panRef.current, zoomRef.current);
        node.x = g.x - dragOffRef.current.x;
        node.y = g.y - dragOffRef.current.y;
        node.vx = 0;
        node.vy = 0;
        startSim(0.28);
        return;
      }

      if (panningRef.current) {
        const dx = e.clientX - dragStartRef.current.x;
        const dy = e.clientY - dragStartRef.current.y;
        if (Math.hypot(dx, dy) > 3) didDragRef.current = true;
        const nextPan = { x: panStartRef.current.x + dx, y: panStartRef.current.y + dy };
        panRef.current = nextPan;
        setPan(nextPan);
        return;
      }

      const hit = hitNode(e.clientX, e.clientY, canvas, nodesRef.current, dimensionsRef.current, panRef.current, zoomRef.current);
      const nextHov = hit?.id ?? null;
      if (nextHov !== hoveredRef.current) {
        hoveredRef.current = nextHov;
        setHovered(nextHov);
      }
      canvas.style.cursor = hit ? "pointer" : "grab";
    },
    [startSim],
  );

  const releaseDrag = useCallback(() => {
    const canvas = canvasRef.current;
    if (draggingNodeRef.current) {
      const node = nodesRef.current.find((n) => n.id === draggingNodeRef.current);
      if (node) node.fixed = false;
      draggingNodeRef.current = null;
      startSim(0.25);
    }
    if (panningRef.current) {
      panningRef.current = false;
    }
    if (canvas) canvas.style.cursor = hoveredRef.current ? "pointer" : "grab";
  }, [startSim]);

  const handleMouseLeave = useCallback(() => {
    hoveredRef.current = null;
    setHovered(null);
    releaseDrag();
  }, [releaseDrag]);

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      if (didDragRef.current) {
        didDragRef.current = false;
        return;
      }
      const canvas = canvasRef.current;
      if (!canvas) return;
      const node = hitNode(e.clientX, e.clientY, canvas, nodesRef.current, dimensionsRef.current, panRef.current, zoomRef.current);
      if (node) {
        openNoteRespectingSetting(node.id);
        setGraphViewOpen(false);
      }
    },
    [openNoteRespectingSetting, setGraphViewOpen],
  );

  // Zoom smoothly toward cursor position
  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dims = dimensionsRef.current;
    const mx = e.clientX - rect.left - dims.w / 2;
    const my = e.clientY - rect.top - dims.h / 2;

    const oldZoom = zoomRef.current;
    const factor = e.deltaY > 0 ? 0.88 : 1.13;
    const nextZoom = Math.min(Math.max(oldZoom * factor, 0.06), 6);
    const ratio = nextZoom / oldZoom;

    const oldPan = panRef.current;
    const nextPan = {
      x: mx - (mx - oldPan.x) * ratio,
      y: my - (my - oldPan.y) * ratio,
    };
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
  }, []);

  const hoveredNode = hovered ? nodesRef.current.find((n) => n.id === hovered) : null;

  // ── Render ──

  return (
    <div style={S.overlay} onClick={() => setGraphViewOpen(false)}>
      <div style={S.panel} onClick={(e) => e.stopPropagation()}>
        <div style={S.header}>
          <span style={S.title}>Graph View</span>

          <div style={S.searchWrap}>
            <Search size={11} color="var(--muted)" style={{ flexShrink: 0 }} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter notes…"
              style={S.searchInput}
            />
            {searchQuery && (
              <button style={S.clearBtn} onClick={() => setSearchQuery("")} title="Clear filter">
                <X size={10} />
              </button>
            )}
          </div>

          <div style={S.headerActions}>
            <span style={S.stat}>
              {scanning
                ? "Scanning links…"
                : `${counts.notes} notes · ${counts.links} links${counts.clusters > 1 ? ` · ${counts.clusters} clusters` : ""}`}
            </span>

            {currentNoteId && (
              <button
                style={{
                  ...S.pillBtn,
                  background: localMode ? "var(--overlay)" : "transparent",
                  color: localMode ? "var(--green)" : "var(--subtle)",
                }}
                onClick={() => setLocalMode((v) => !v)}
                title="Toggle local 2-hop graph around the active note"
              >
                <Focus size={11} />
                <span>Local</span>
              </button>
            )}

            {!localMode && (
              <button
                style={{
                  ...S.pillBtn,
                  background: !showOrphans ? "var(--overlay)" : "transparent",
                  color: !showOrphans ? "var(--lavender)" : "var(--subtle)",
                }}
                onClick={() => setShowOrphans((v) => !v)}
                title={showOrphans ? `Hide ${counts.orphans} unlinked notes` : `Show ${counts.orphans} unlinked notes`}
              >
                {showOrphans ? <Eye size={11} /> : <EyeOff size={11} />}
                <span>Orphans</span>
              </button>
            )}

            <button style={S.iconBtn} onClick={fitView} title="Fit graph to view">
              <Maximize2 size={13} />
            </button>
            <button
              style={S.iconBtn}
              onClick={() => {
                setHovered(null);
                buildAndLayout();
              }}
              title="Reset layout"
            >
              <RefreshCw size={13} />
            </button>
            <button
              style={S.iconBtn}
              onClick={() => setZoom((z) => Math.min(z * 1.25, 6))}
              title="Zoom in"
            >
              <ZoomIn size={13} />
            </button>
            <button
              style={S.iconBtn}
              onClick={() => setZoom((z) => Math.max(z / 1.25, 0.06))}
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
            style={{ width: "100%", height: "100%", display: "block", cursor: "grab" }}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={releaseDrag}
            onMouseLeave={handleMouseLeave}
            onClick={handleClick}
            onWheel={handleWheel}
          />
          {!scanning && counts.notes > 0 && counts.links === 0 && (
            <div style={S.emptyHint}>
              No links found between notes yet — connect notes with <code>[[Note Title]]</code> or Markdown links.
            </div>
          )}
        </div>

        <div style={S.legend}>
          {hoveredNode ? (
            <span style={{ ...S.li, color: "var(--text)", gap: 8 }}>
              <span style={{ fontWeight: 600 }}>{hoveredNode.title}</span>
              <span style={{ color: "var(--muted)" }}>{hoveredNode.path}</span>
              <span style={{ color: "var(--lavender)" }}>
                {hoveredNode.outDegree} out · {hoveredNode.inDegree} in
              </span>
            </span>
          ) : (
            <>
              <span style={S.li}>
                <span style={{ ...S.dot, background: "var(--blue)" }} /> Linked
              </span>
              <span style={S.li}>
                <span style={{ ...S.dot, background: "var(--muted)" }} /> Orphan
              </span>
              <span style={S.li}>
                <span style={{ ...S.dot, background: "var(--green)" }} /> Active
              </span>
              <span style={S.li}>
                <span style={{ ...S.dot, background: "var(--yellow)" }} /> Starred
              </span>
              <span style={S.li}>
                <span style={{ ...S.dot, background: "var(--mauve)" }} /> Hovered
              </span>
            </>
          )}
          <span style={{ ...S.li, color: "var(--muted)", marginLeft: "auto" }}>
            Scroll zoom · Drag canvas to pan · Click node to open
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
    width: "min(92vw, 1040px)",
    height: "min(86vh, 720px)",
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
    padding: "8px 12px",
    borderBottom: "1px solid var(--overlay)",
    flexWrap: "wrap",
  },
  title: { fontSize: 13, fontWeight: 600, color: "var(--text)", flexShrink: 0 },
  searchWrap: {
    display: "flex",
    alignItems: "center",
    gap: 5,
    background: "var(--bg)",
    border: "1px solid var(--overlay)",
    borderRadius: 6,
    padding: "3px 7px",
    width: 160,
  },
  searchInput: {
    background: "transparent",
    border: "none",
    outline: "none",
    color: "var(--text)",
    fontSize: 11,
    width: "100%",
    minWidth: 0,
  },
  clearBtn: {
    display: "flex",
    alignItems: "center",
    color: "var(--muted)",
    cursor: "pointer",
    padding: 0,
    background: "none",
    border: "none",
  },
  stat: { fontSize: 11, color: "var(--muted)", marginRight: 4, whiteSpace: "nowrap" },
  headerActions: { display: "flex", alignItems: "center", gap: 4, marginLeft: "auto" },
  pillBtn: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    fontSize: 11,
    cursor: "pointer",
    padding: "3px 7px",
    borderRadius: 5,
    border: "1px solid var(--overlay)",
  },
  iconBtn: {
    display: "flex",
    alignItems: "center",
    color: "var(--subtle)",
    cursor: "pointer",
    padding: 4,
    borderRadius: 4,
    background: "none",
    border: "none",
  },
  canvasWrap: {
    flex: 1,
    background: "var(--bg)",
    overflow: "hidden",
    position: "relative",
  },
  emptyHint: {
    position: "absolute",
    bottom: 12,
    left: "50%",
    transform: "translateX(-50%)",
    background: "var(--surface)",
    border: "1px solid var(--overlay)",
    borderRadius: 6,
    padding: "6px 12px",
    fontSize: 11,
    color: "var(--subtext)",
    pointerEvents: "none",
    whiteSpace: "nowrap",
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
