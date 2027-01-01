/**
 * Pure Graph View engine: link extraction & resolution, connected-component
 * topology seeding, Barnes-Hut quadtree repulsion, degree-normalized springs,
 * and camera auto-fit.
 *
 * Kept separate from GraphView.tsx so all link-matching rules and layout
 * physics can be unit-tested deterministically without a DOM or canvas.
 */

import type { Note } from "@/store";
import { extractNoteMeta, type NoteMeta } from "@/lib/noteMeta";
import { decodeLinkPath, resolveVaultPath } from "@/lib/vaultLinks";
import { isMarkdownFile } from "@/lib/fileTypes";

export interface GraphNode {
  id: string;
  title: string;
  path: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  starred: boolean;
  isActive: boolean;
  degree: number;
  inDegree: number;
  outDegree: number;
  componentId: number;
  componentSize: number;
  fixed?: boolean;
}

export interface GraphEdge {
  source: string;
  target: string;
  bidirectional: boolean;
}

export interface GraphBuildOptions {
  notes: Note[];
  noteMeta: Map<string, NoteMeta>;
  noteContent: Map<string, string>;
  starredNoteIds: string[];
  activeNoteId?: string | null;
  defaultAttachmentFolder?: string;
  graphNodeLimit: number;
  showOrphans?: boolean;
  localCenterId?: string | null;
  localDepth?: number;
}

export interface BuiltGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  totalNotes: number;
  orphanCount: number;
  linkedNoteCount: number;
  componentCount: number;
  linkedRadius: number;
}

export interface SimState {
  alpha: number;
  linkedRadius: number;
}

export interface FitTransform {
  panX: number;
  panY: number;
  zoom: number;
}

const FM_WIKILINK_RE = /!?\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5)); // ~2.39996 rad

// ─── Node sizing ────────────────────────────────────────────────────────────

export function nodeRadius(node: Pick<GraphNode, "degree" | "starred" | "isActive">): number {
  if (node.degree === 0) {
    return node.isActive ? 6.5 : node.starred ? 6 : 3.5;
  }
  const base = 4.5 + Math.min(Math.sqrt(node.degree) * 2.2, 11.5);
  return node.starred || node.isActive ? base + 1.2 : base;
}

// ─── Path / link helpers ────────────────────────────────────────────────────

function normalizePath(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

function stripMdExt(p: string): string {
  return p.replace(/\.(md|markdown|mdown|mkdn|mdwn)$/i, "");
}

function dirname(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx >= 0 ? p.slice(0, idx) : "";
}

function basename(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function commonDirDepth(aPath: string, bPath: string): number {
  const aParts = dirname(aPath).split("/").filter(Boolean);
  const bParts = dirname(bPath).split("/").filter(Boolean);
  let i = 0;
  while (i < aParts.length && i < bParts.length && aParts[i] === bParts[i]) i++;
  return i;
}

function isAttachmentPath(path: string, attachmentFolder?: string): boolean {
  if (!attachmentFolder) return false;
  const folder = normalizePath(attachmentFolder).toLowerCase();
  if (!folder) return false;
  const lower = normalizePath(path).toLowerCase();
  return lower === folder || lower.startsWith(folder + "/");
}

function isGraphEligibleNote(note: Note, attachmentFolder?: string): boolean {
  if (isAttachmentPath(note.path, attachmentFolder)) return false;
  // Include all Markdown notes (and extensionless notes used in tests/mocks),
  // excluding binary/media/non-note files when detectAllExtensions is on.
  const base = basename(note.path);
  return isMarkdownFile(note.path) || !base.includes(".");
}

/** Extract any `[[wikilinks]]` embedded inside frontmatter property values. */
export function extractFrontmatterLinks(frontmatter: Record<string, string> | undefined): string[] {
  if (!frontmatter) return [];
  const out: string[] = [];
  for (const val of Object.values(frontmatter)) {
    if (!val || !val.includes("[[")) continue;
    FM_WIKILINK_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FM_WIKILINK_RE.exec(val)) !== null) {
      const target = m[1].trim();
      if (target) out.push(target);
    }
  }
  return out;
}

/** Extract all raw outgoing link targets for a note from live content or noteMeta. */
export function extractOutgoingTargets(
  note: Note,
  meta: NoteMeta | undefined,
  liveContent: string | undefined,
): string[] {
  const content = liveContent || note.content || "";
  const effectiveMeta = content ? extractNoteMeta(content) : meta;
  if (!effectiveMeta) return [];

  const seen = new Set<string>();
  const out: string[] = [];
  const add = (t: string) => {
    const trimmed = t.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  };

  for (const l of effectiveMeta.links) add(l);
  for (const l of extractFrontmatterLinks(effectiveMeta.frontmatter)) add(l);
  return out;
}

// ─── Link target index & resolver ───────────────────────────────────────────

interface IndexedNote {
  note: Note;
  normPath: string;
  normPathNoExt: string;
  dir: string;
}

export interface NoteLinkIndex {
  byPath: Map<string, IndexedNote>;
  byPathNoExt: Map<string, IndexedNote>;
  byTitle: Map<string, IndexedNote[]>;
  byFilename: Map<string, IndexedNote[]>;
  byFmTitle: Map<string, IndexedNote[]>;
  byAlias: Map<string, IndexedNote[]>;
  all: IndexedNote[];
}

function pushMulti(map: Map<string, IndexedNote[]>, key: string, item: IndexedNote): void {
  if (!key) return;
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
}

export function buildNoteLinkIndex(
  notes: Note[],
  noteMeta: Map<string, NoteMeta>,
  noteContent?: Map<string, string>,
): NoteLinkIndex {
  const byPath = new Map<string, IndexedNote>();
  const byPathNoExt = new Map<string, IndexedNote>();
  const byTitle = new Map<string, IndexedNote[]>();
  const byFilename = new Map<string, IndexedNote[]>();
  const byFmTitle = new Map<string, IndexedNote[]>();
  const byAlias = new Map<string, IndexedNote[]>();
  const all: IndexedNote[] = [];

  for (const note of notes) {
    const normPath = normalizePath(note.path).toLowerCase();
    const normPathNoExt = stripMdExt(normPath);
    const dir = dirname(normPath);
    const item: IndexedNote = { note, normPath, normPathNoExt, dir };
    all.push(item);

    byPath.set(normPath, item);
    byPathNoExt.set(normPathNoExt, item);

    const titleKey = note.title.trim().toLowerCase();
    const baseKey = stripMdExt(basename(normPath));
    pushMulti(byTitle, titleKey, item);
    if (baseKey && baseKey !== titleKey) pushMulti(byTitle, baseKey, item);

    pushMulti(byFilename, basename(normPath), item);

    const live = noteContent?.get(note.id) || note.content;
    const meta = live ? extractNoteMeta(live) : noteMeta.get(note.id);
    if (meta?.frontmatter) {
      const fmTitle = meta.frontmatter.title?.trim().toLowerCase();
      if (fmTitle) pushMulti(byFmTitle, fmTitle, item);

      const aliasRaw = meta.frontmatter.aliases ?? meta.frontmatter.alias;
      if (aliasRaw) {
        for (const raw of aliasRaw.split(",")) {
          const alias = raw.trim().toLowerCase();
          if (alias) pushMulti(byAlias, alias, item);
        }
      }
    }
  }

  return { byPath, byPathNoExt, byTitle, byFilename, byFmTitle, byAlias, all };
}

function pickBestCandidate(
  candidates: IndexedNote[] | undefined,
  sourcePath: string,
  sourceId: string,
): Note | undefined {
  if (!candidates || candidates.length === 0) return undefined;
  const filtered = candidates.filter((c) => c.note.id !== sourceId);
  if (filtered.length === 0) return undefined;
  if (filtered.length === 1) return filtered[0].note;

  const srcNorm = normalizePath(sourcePath).toLowerCase();
  const srcDir = dirname(srcNorm);

  let best = filtered[0];
  let bestScore = -1;
  for (const c of filtered) {
    const sameDir = c.dir === srcDir ? 1000 : 0;
    const shared = commonDirDepth(srcNorm, c.normPath) * 20;
    const shortBonus = Math.max(0, 50 - c.normPath.length * 0.1);
    const score = sameDir + shared + shortBonus;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best.note;
}

/**
 * Resolve a raw link target (wikilink or Markdown vault link) from `sourceNote`
 * to a target note in `index`.
 */
export function resolveGraphLink(
  rawTarget: string,
  sourceNote: Note,
  index: NoteLinkIndex,
): Note | undefined {
  // Strip |alias, #heading, ^block, ?query and URL-decode (%20 etc.)
  let cleaned = rawTarget.trim();
  const pipeIdx = cleaned.indexOf("|");
  if (pipeIdx >= 0) cleaned = cleaned.slice(0, pipeIdx);
  const fragIdx = cleaned.search(/[#?^]/);
  if (fragIdx >= 0) cleaned = cleaned.slice(0, fragIdx);
  cleaned = decodeLinkPath(cleaned).trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleaned) return undefined;

  const lower = cleaned.toLowerCase();
  const lowerNoExt = stripMdExt(lower);
  const sourceNorm = normalizePath(sourceNote.path).toLowerCase();
  const sourceDir = dirname(sourceNorm);

  const tryExactPath = (p: string | null): Note | undefined => {
    if (!p) return undefined;
    const lp = normalizePath(p).toLowerCase();
    const lpNoExt = stripMdExt(lp);
    const hit = index.byPath.get(lp) ?? index.byPath.get(`${lp}.md`) ?? index.byPathNoExt.get(lpNoExt);
    if (hit && hit.note.id !== sourceNote.id) return hit.note;
    return undefined;
  };

  // 1. Explicit relative or root-anchored paths (./, ../, /)
  if (lower.startsWith("./") || lower.startsWith("../") || lower.startsWith("/")) {
    const rel = tryExactPath(resolveVaultPath(sourceDir, cleaned));
    if (rel) return rel;
    const root = tryExactPath(resolveVaultPath("", cleaned));
    if (root) return root;
  }

  // 2. Direct vault-relative path match
  const exact = tryExactPath(cleaned);
  if (exact) return exact;

  // 3. Relative to source note's folder (e.g. `sub/note.md` from `docs/index.md`)
  if (sourceDir) {
    const fromFolder = tryExactPath(resolveVaultPath(sourceDir, cleaned));
    if (fromFolder) return fromFolder;
  }

  // 4. Shortest-path suffix match (e.g. `web/spec` -> `projects/web/spec.md`)
  if (lowerNoExt.includes("/")) {
    const suffix = "/" + lowerNoExt;
    const matches = index.all.filter(
      (item) => item.normPathNoExt === lowerNoExt || item.normPathNoExt.endsWith(suffix),
    );
    const picked = pickBestCandidate(matches, sourceNote.path, sourceNote.id);
    if (picked) return picked;
  }

  // 5. Title / basename match
  const byTitle = pickBestCandidate(index.byTitle.get(lowerNoExt), sourceNote.path, sourceNote.id);
  if (byTitle) return byTitle;

  // 6. Filename with extension match (e.g. `Note.md`)
  const byFile = pickBestCandidate(index.byFilename.get(lower), sourceNote.path, sourceNote.id);
  if (byFile) return byFile;

  // 7. Frontmatter title match
  const byFm = pickBestCandidate(index.byFmTitle.get(lowerNoExt), sourceNote.path, sourceNote.id);
  if (byFm) return byFm;

  // 8. Frontmatter alias match
  return pickBestCandidate(index.byAlias.get(lowerNoExt), sourceNote.path, sourceNote.id);
}

// ─── Connected components ───────────────────────────────────────────────────

function assignConnectedComponents(nodes: GraphNode[], edges: GraphEdge[]): number {
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    adj.get(e.source)?.push(e.target);
    adj.get(e.target)?.push(e.source);
  }

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>();
  const components: GraphNode[][] = [];

  for (const n of nodes) {
    if (visited.has(n.id)) continue;
    const comp: GraphNode[] = [];
    const queue = [n.id];
    visited.add(n.id);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const node = nodeById.get(cur);
      if (node) comp.push(node);
      for (const next of adj.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    components.push(comp);
  }

  // Sort components largest-first so componentId 0 is the primary cluster
  components.sort((a, b) => b.length - a.length);
  components.forEach((comp, idx) => {
    for (const n of comp) {
      n.componentId = idx;
      n.componentSize = comp.length;
    }
  });
  return components.length;
}

// ─── Topology-aware initial seeding ─────────────────────────────────────────

function deterministicAngle(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 0xffffffff) * Math.PI * 2;
}

/**
 * Place connected components in non-overlapping regions with BFS radial tree
 * seeding inside each component, and place orphans cleanly in an outer halo
 * so the graph unfolds organically instead of collapsing into a uniform ball.
 */
export function seedGraphPositions(nodes: GraphNode[], edges: GraphEdge[], seedOffset = 0): number {
  if (nodes.length === 0) return 0;

  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    adj.get(e.source)?.push(e.target);
    adj.get(e.target)?.push(e.source);
  }

  const byComp = new Map<number, GraphNode[]>();
  const orphans: GraphNode[] = [];
  for (const n of nodes) {
    if (n.degree === 0) {
      orphans.push(n);
    } else {
      const list = byComp.get(n.componentId);
      if (list) list.push(n);
      else byComp.set(n.componentId, [n]);
    }
  }

  const linkedComps = [...byComp.values()].sort((a, b) => b.length - a.length);
  const placedCircles: Array<{ x: number; y: number; r: number }> = [];
  let maxLinkedExtent = 0;

  for (let cIdx = 0; cIdx < linkedComps.length; cIdx++) {
    const comp = linkedComps[cIdx];
    // Estimate generous cluster radius based on node count
    const clusterR = Math.max(55, Math.sqrt(comp.length) * 46);

    // Find a non-overlapping center on a golden-angle spiral
    let cx = 0;
    let cy = 0;
    if (cIdx > 0) {
      let step = cIdx;
      const gap = 55;
      while (step < 5000) {
        const angle = step * GOLDEN_ANGLE + seedOffset;
        const dist = (placedCircles[0]?.r ?? 80) + clusterR + gap + Math.sqrt(step) * 38;
        const tx = Math.cos(angle) * dist;
        const ty = Math.sin(angle) * dist;
        let overlaps = false;
        for (const prev of placedCircles) {
          const dx = tx - prev.x;
          const dy = ty - prev.y;
          const minD = prev.r + clusterR + gap;
          if (dx * dx + dy * dy < minD * minD) {
            overlaps = true;
            break;
          }
        }
        if (!overlaps) {
          cx = tx;
          cy = ty;
          break;
        }
        step++;
      }
    }
    placedCircles.push({ x: cx, y: cy, r: clusterR });

    // Seed nodes within this component via BFS from highest-degree hub
    const sortedComp = [...comp].sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id));
    const root = sortedComp[0];
    const compIds = new Set(comp.map((n) => n.id));
    const nodeById = new Map(comp.map((n) => [n.id, n]));

    const depthMap = new Map<string, number>([[root.id, 0]]);
    const parentMap = new Map<string, string>();
    const layers: GraphNode[][] = [[root]];
    const queue = [root.id];

    while (queue.length > 0) {
      const cur = queue.shift()!;
      const curDepth = depthMap.get(cur)!;
      const neighbors = (adj.get(cur) ?? [])
        .filter((nid) => compIds.has(nid) && !depthMap.has(nid))
        .sort((a, b) => (nodeById.get(b)?.degree ?? 0) - (nodeById.get(a)?.degree ?? 0));
      for (const next of neighbors) {
        depthMap.set(next, curDepth + 1);
        parentMap.set(next, cur);
        if (!layers[curDepth + 1]) layers[curDepth + 1] = [];
        layers[curDepth + 1].push(nodeById.get(next)!);
        queue.push(next);
      }
    }

    const angleMap = new Map<string, number>();
    root.x = cx;
    root.y = cy;
    root.vx = 0;
    root.vy = 0;
    angleMap.set(root.id, seedOffset);

    for (let d = 1; d < layers.length; d++) {
      const layer = layers[d];
      // Group siblings by parent so branches fan out cohesively
      layer.sort((a, b) => {
        const pa = angleMap.get(parentMap.get(a.id) ?? root.id) ?? 0;
        const pb = angleMap.get(parentMap.get(b.id) ?? root.id) ?? 0;
        return pa - pb || a.id.localeCompare(b.id);
      });
      const ringR = d * 68;
      for (let i = 0; i < layer.length; i++) {
        const n = layer[i];
        const baseA = (i / layer.length) * Math.PI * 2 + seedOffset + d * 0.45;
        const jitter = (deterministicAngle(n.id) - Math.PI) * (0.25 / Math.max(1, layer.length));
        const a = baseA + jitter;
        angleMap.set(n.id, a);
        n.x = cx + Math.cos(a) * ringR;
        n.y = cy + Math.sin(a) * ringR;
        n.vx = 0;
        n.vy = 0;
        const extent = Math.hypot(n.x, n.y) + 20;
        if (extent > maxLinkedExtent) maxLinkedExtent = extent;
      }
    }
    const compExtent = Math.hypot(cx, cy) + clusterR;
    if (compExtent > maxLinkedExtent) maxLinkedExtent = compExtent;
  }

  // Place orphans in a loose outer halo (or spacious Fermat spiral if vault has 0 links)
  orphans.sort((a, b) => Number(b.starred) - Number(a.starred) || a.title.localeCompare(b.title));
  if (orphans.length > 0) {
    if (linkedComps.length > 0) {
      const innerR = Math.max(maxLinkedExtent + 120, 180);
      const spacing = 36;
      // Place along concentric / spiral halo outside the linked core
      let r = innerR;
      let idx = 0;
      while (idx < orphans.length) {
        const circumference = 2 * Math.PI * r;
        const countOnRing = Math.max(12, Math.floor(circumference / spacing));
        const take = Math.min(countOnRing, orphans.length - idx);
        const ringOffset = seedOffset + (r * 0.017);
        for (let k = 0; k < take; k++) {
          const n = orphans[idx++];
          const a = (k / take) * Math.PI * 2 + ringOffset;
          n.x = Math.cos(a) * r;
          n.y = Math.sin(a) * r;
          n.vx = 0;
          n.vy = 0;
        }
        r += spacing;
      }
    } else {
      // Zero-link vault: spacious Fermat spiral
      const spacing = 36;
      for (let i = 0; i < orphans.length; i++) {
        const n = orphans[i];
        const r = spacing * Math.sqrt(i + 0.5);
        const a = i * GOLDEN_ANGLE + seedOffset;
        n.x = Math.cos(a) * r;
        n.y = Math.sin(a) * r;
        n.vx = 0;
        n.vy = 0;
      }
    }
  }

  return maxLinkedExtent;
}

// ─── Graph builder ──────────────────────────────────────────────────────────

export function buildVaultGraph(options: GraphBuildOptions): BuiltGraph {
  const {
    notes,
    noteMeta,
    noteContent,
    starredNoteIds,
    activeNoteId,
    defaultAttachmentFolder,
    graphNodeLimit,
    showOrphans = true,
    localCenterId = null,
    localDepth = 2,
  } = options;

  const starredSet = new Set(starredNoteIds);
  const eligible = notes.filter((n) => isGraphEligibleNote(n, defaultAttachmentFolder));
  const eligibleIds = new Set(eligible.map((n) => n.id));
  const index = buildNoteLinkIndex(eligible, noteMeta, noteContent);

  // Extract directed edges across ALL eligible notes first so node capping never
  // discards hubs or breaks links prematurely.
  const directedPairs = new Set<string>();
  const undirectedMap = new Map<string, { source: string; target: string; bidirectional: boolean }>();
  const degreeMap = new Map<string, number>();
  const inDegreeMap = new Map<string, number>();
  const outDegreeMap = new Map<string, number>();
  const adjAll = new Map<string, Set<string>>();

  for (const n of eligible) {
    degreeMap.set(n.id, 0);
    inDegreeMap.set(n.id, 0);
    outDegreeMap.set(n.id, 0);
    adjAll.set(n.id, new Set());
  }

  for (const source of eligible) {
    const targets = extractOutgoingTargets(source, noteMeta.get(source.id), noteContent.get(source.id));
    for (const raw of targets) {
      const target = resolveGraphLink(raw, source, index);
      if (!target || target.id === source.id || !eligibleIds.has(target.id)) continue;

      const dirKey = `${source.id}\0${target.id}`;
      if (directedPairs.has(dirKey)) continue;
      directedPairs.add(dirKey);

      outDegreeMap.set(source.id, (outDegreeMap.get(source.id) ?? 0) + 1);
      inDegreeMap.set(target.id, (inDegreeMap.get(target.id) ?? 0) + 1);

      const revKey = `${target.id}\0${source.id}`;
      const pairKey = source.id < target.id ? `${source.id}\0${target.id}` : `${target.id}\0${source.id}`;
      const existing = undirectedMap.get(pairKey);
      if (existing) {
        if (directedPairs.has(revKey)) existing.bidirectional = true;
      } else {
        undirectedMap.set(pairKey, {
          source: source.id,
          target: target.id,
          bidirectional: directedPairs.has(revKey),
        });
        adjAll.get(source.id)!.add(target.id);
        adjAll.get(target.id)!.add(source.id);
        degreeMap.set(source.id, (degreeMap.get(source.id) ?? 0) + 1);
        degreeMap.set(target.id, (degreeMap.get(target.id) ?? 0) + 1);
      }
    }
  }

  let orphanCount = 0;
  let linkedNoteCount = 0;
  for (const n of eligible) {
    if ((degreeMap.get(n.id) ?? 0) === 0) orphanCount++;
    else linkedNoteCount++;
  }

  // Select visible notes (Local Graph neighborhood vs Global Graph)
  let selected: Note[];
  if (localCenterId && eligibleIds.has(localCenterId)) {
    const keepIds = new Set<string>([localCenterId]);
    let frontier = [localCenterId];
    for (let depth = 0; depth < localDepth && frontier.length > 0; depth++) {
      const nextFrontier: string[] = [];
      for (const id of frontier) {
        for (const nbr of adjAll.get(id) ?? []) {
          if (!keepIds.has(nbr)) {
            keepIds.add(nbr);
            nextFrontier.push(nbr);
          }
        }
      }
      frontier = nextFrontier;
    }
    selected = eligible.filter((n) => keepIds.has(n.id));
  } else {
    selected = showOrphans
      ? eligible
      : eligible.filter((n) => (degreeMap.get(n.id) ?? 0) > 0 || n.id === activeNoteId);

    if (selected.length > graphNodeLimit) {
      selected = [...selected]
        .sort((a, b) => {
          const aAct = a.id === activeNoteId ? 1 : 0;
          const bAct = b.id === activeNoteId ? 1 : 0;
          if (aAct !== bAct) return bAct - aAct;
          const aStar = starredSet.has(a.id) ? 1 : 0;
          const bStar = starredSet.has(b.id) ? 1 : 0;
          if (aStar !== bStar) return bStar - aStar;
          const aDeg = degreeMap.get(a.id) ?? 0;
          const bDeg = degreeMap.get(b.id) ?? 0;
          if (aDeg !== bDeg) return bDeg - aDeg;
          return b.updatedAt - a.updatedAt;
        })
        .slice(0, graphNodeLimit);
    }
  }

  const keptIds = new Set(selected.map((n) => n.id));
  const edges: GraphEdge[] = [];
  const finalDeg = new Map<string, number>();
  const finalIn = new Map<string, number>();
  const finalOut = new Map<string, number>();

  for (const e of undirectedMap.values()) {
    if (!keptIds.has(e.source) || !keptIds.has(e.target)) continue;
    edges.push(e);
    finalDeg.set(e.source, (finalDeg.get(e.source) ?? 0) + 1);
    finalDeg.set(e.target, (finalDeg.get(e.target) ?? 0) + 1);
    finalOut.set(e.source, (finalOut.get(e.source) ?? 0) + 1);
    finalIn.set(e.target, (finalIn.get(e.target) ?? 0) + 1);
    if (e.bidirectional) {
      finalOut.set(e.target, (finalOut.get(e.target) ?? 0) + 1);
      finalIn.set(e.source, (finalIn.get(e.source) ?? 0) + 1);
    }
  }

  const graphNodes: GraphNode[] = selected.map((n) => ({
    id: n.id,
    title: n.title,
    path: n.path,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    starred: starredSet.has(n.id),
    isActive: n.id === activeNoteId,
    degree: finalDeg.get(n.id) ?? 0,
    inDegree: finalIn.get(n.id) ?? 0,
    outDegree: finalOut.get(n.id) ?? 0,
    componentId: 0,
    componentSize: 1,
  }));

  const componentCount = assignConnectedComponents(graphNodes, edges);
  const linkedRadius = seedGraphPositions(graphNodes, edges);

  return {
    nodes: graphNodes,
    edges,
    totalNotes: eligible.length,
    orphanCount,
    linkedNoteCount,
    componentCount,
    linkedRadius,
  };
}

// ─── Barnes-Hut Quadtree for O(N log N) repulsion ───────────────────────────

interface QuadNode {
  cx: number;
  cy: number;
  half: number;
  mass: number;
  comX: number; // center of mass X
  comY: number; // center of mass Y
  body: GraphNode | null;
  children: (QuadNode | null)[] | null;
}

function nodeCharge(n: GraphNode): number {
  return n.degree === 0 ? 0.85 : 1 + Math.min(n.degree, 24) * 0.28;
}

function createQuad(cx: number, cy: number, half: number): QuadNode {
  return { cx, cy, half, mass: 0, comX: 0, comY: 0, body: null, children: null };
}

function quadIndex(q: QuadNode, x: number, y: number): number {
  return (x >= q.cx ? 1 : 0) | (y >= q.cy ? 2 : 0);
}

function insertQuad(q: QuadNode, n: GraphNode, charge: number, depth = 0): void {
  const newMass = q.mass + charge;
  q.comX = (q.comX * q.mass + n.x * charge) / newMass;
  q.comY = (q.comY * q.mass + n.y * charge) / newMass;
  q.mass = newMass;

  if (depth >= 24) return;

  if (q.body === null && q.children === null) {
    q.body = n;
    return;
  }

  if (q.children === null) {
    q.children = [null, null, null, null];
    const existing = q.body!;
    q.body = null;
    insertIntoChild(q, existing, nodeCharge(existing), depth + 1);
  }
  insertIntoChild(q, n, charge, depth + 1);
}

function insertIntoChild(q: QuadNode, n: GraphNode, charge: number, depth: number): void {
  const idx = quadIndex(q, n.x, n.y);
  let child = q.children![idx];
  if (!child) {
    const half = q.half * 0.5;
    const cx = q.cx + (idx & 1 ? half : -half);
    const cy = q.cy + (idx & 2 ? half : -half);
    child = createQuad(cx, cy, half);
    q.children![idx] = child;
  }
  insertQuad(child, n, charge, depth);
}

function buildQuadtree(nodes: GraphNode[]): QuadNode {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const half = Math.max(maxX - minX, maxY - minY, 100) * 0.55;
  const root = createQuad(cx, cy, half);
  for (const n of nodes) {
    insertQuad(root, n, nodeCharge(n));
  }
  return root;
}

const BH_THETA_SQ = 0.75 * 0.75;
const K_REPEL = 2600;
const SOFT_SQ = 90;

function applyQuadRepulsion(q: QuadNode, n: GraphNode, qN: number, alpha: number): void {
  if (q.mass === 0) return;
  if (q.body === n) return;

  const dx = q.comX - n.x;
  const dy = q.comY - n.y;
  let distSq = dx * dx + dy * dy;

  if (q.children === null) {
    if (distSq < 0.01) {
      const a = deterministicAngle(n.id);
      n.vx -= Math.cos(a) * 1.5;
      n.vy -= Math.sin(a) * 1.5;
      return;
    }
    const dist = Math.sqrt(distSq);
    const f = ((K_REPEL * qN * q.mass) / (distSq + SOFT_SQ)) * alpha;
    n.vx -= (dx / dist) * f;
    n.vy -= (dy / dist) * f;

    // Short-range collision separation against leaf body
    if (q.body) {
      const minD = nodeRadius(n) + nodeRadius(q.body) + 14;
      if (dist < minD) {
        const push = (minD - dist) * 0.35;
        n.vx -= (dx / dist) * push;
        n.vy -= (dy / dist) * push;
      }
    }
    return;
  }

  const size = q.half * 2;
  if ((size * size) / (distSq + 1) < BH_THETA_SQ) {
    if (distSq < 1) distSq = 1;
    const dist = Math.sqrt(distSq);
    const f = ((K_REPEL * qN * q.mass) / (distSq + SOFT_SQ)) * alpha;
    n.vx -= (dx / dist) * f;
    n.vy -= (dy / dist) * f;
    return;
  }

  for (let i = 0; i < 4; i++) {
    const child = q.children[i];
    if (child) applyQuadRepulsion(child, n, qN, alpha);
  }
}

// ─── Force-directed physics step ────────────────────────────────────────────

export function createSimState(linkedRadius: number): SimState {
  return { alpha: 1.0, linkedRadius };
}

/**
 * Advance the force-directed layout by one tick.
 * Returns `true` if the simulation should keep running.
 */
export function stepSimulation(
  nodes: GraphNode[],
  edges: GraphEdge[],
  state: SimState,
): boolean {
  const count = nodes.length;
  if (count === 0) return false;

  const alpha = state.alpha;
  const nodeById = new Map<string, GraphNode>();
  for (let i = 0; i < count; i++) nodeById.set(nodes[i].id, nodes[i]);

  // 1. Many-body repulsion (exact for small graphs, Barnes-Hut O(N log N) for larger)
  if (count <= 80) {
    for (let i = 0; i < count; i++) {
      const a = nodes[i];
      const qA = nodeCharge(a);
      const rA = nodeRadius(a);
      for (let j = i + 1; j < count; j++) {
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distSq = dx * dx + dy * dy;
        if (distSq < 0.01) {
          const ang = deterministicAngle(a.id + b.id);
          dx = Math.cos(ang);
          dy = Math.sin(ang);
          distSq = 1;
        }
        const dist = Math.sqrt(distSq);
        const f = ((K_REPEL * qA * nodeCharge(b)) / (distSq + SOFT_SQ)) * alpha;
        const nx = dx / dist;
        const ny = dy / dist;
        a.vx -= nx * f;
        a.vy -= ny * f;
        b.vx += nx * f;
        b.vy += ny * f;

        // Short-range collision avoidance
        const minD = rA + nodeRadius(b) + 14;
        if (dist < minD) {
          const push = (minD - dist) * 0.3;
          a.vx -= nx * push;
          a.vy -= ny * push;
          b.vx += nx * push;
          b.vy += ny * push;
        }
      }
    }
  } else {
    const tree = buildQuadtree(nodes);
    for (let i = 0; i < count; i++) {
      const n = nodes[i];
      if (!n.fixed) applyQuadRepulsion(tree, n, nodeCharge(n), alpha);
    }
  }

  // 2. Degree-normalized spring attraction along edges
  const kSpring = 0.095;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const a = nodeById.get(e.source);
    const b = nodeById.get(e.target);
    if (!a || !b) continue;

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const ideal = 68 + Math.min(a.degree + b.degree, 18) * 3.5;
    const force = kSpring * (dist - ideal) * Math.max(alpha, 0.25);

    const invA = 1 / Math.sqrt(Math.max(1, a.degree));
    const invB = 1 / Math.sqrt(Math.max(1, b.degree));
    const norm = 2 / (invA + invB);
    const wA = invA * norm;
    const wB = invB * norm;

    const nx = dx / dist;
    const ny = dy / dist;
    if (!a.fixed) {
      a.vx += nx * force * wA;
      a.vy += ny * force * wA;
    }
    if (!b.fixed) {
      b.vx -= nx * force * wB;
      b.vy -= ny * force * wB;
    }
  }

  // 3. Topology-aware gentle centering:
  //    - Connected nodes get very light centering so clusters stay separated.
  //    - Orphans (when linked clusters exist) stay in a quiet outer halo so
  //      they don't invade the linked graph and form a giant uniform ball.
  let maxLinkedDist = 0;
  let orphanCount = 0;
  for (let i = 0; i < count; i++) {
    const n = nodes[i];
    if (n.degree > 0) {
      const r = Math.hypot(n.x, n.y);
      if (r > maxLinkedDist) maxLinkedDist = r;
    } else {
      orphanCount++;
    }
  }
  const hasLinked = maxLinkedDist > 0;
  const orphanInnerR = Math.max(maxLinkedDist + 110, state.linkedRadius + 90, 170);
  const orphanOuterR = orphanInnerR + Math.max(220, Math.sqrt(orphanCount) * 34);

  let maxSpeedSq = 0;
  const maxSpd = 26 * Math.max(alpha, 0.2);

  for (let i = 0; i < count; i++) {
    const n = nodes[i];
    if (n.fixed) {
      n.vx = 0;
      n.vy = 0;
      continue;
    }

    if (n.degree > 0) {
      const g = 0.0018 * (1 + Math.min(n.degree, 12) * 0.06) * Math.max(alpha, 0.2);
      n.vx -= n.x * g;
      n.vy -= n.y * g;
    } else if (hasLinked) {
      const r = Math.hypot(n.x, n.y) || 1;
      if (r < orphanInnerR) {
        // Gently push orphans out of the linked cluster core
        const push = (orphanInnerR - r) * 0.025 * Math.max(alpha, 0.25);
        n.vx += (n.x / r) * push;
        n.vy += (n.y / r) * push;
      } else if (r > orphanOuterR) {
        // Soft outer leash so orphans don't drift off to infinity
        const pull = (r - orphanOuterR) * 0.004 * Math.max(alpha, 0.2);
        n.vx -= (n.x / r) * pull;
        n.vy -= (n.y / r) * pull;
      }
    } else {
      // All-orphan vault: ultra-gentle centering
      const g = 0.0012 * Math.max(alpha, 0.2);
      n.vx -= n.x * g;
      n.vy -= n.y * g;
    }

    n.vx *= 0.78;
    n.vy *= 0.78;

    const spdSq = n.vx * n.vx + n.vy * n.vy;
    if (spdSq > maxSpd * maxSpd) {
      const scale = maxSpd / Math.sqrt(spdSq);
      n.vx *= scale;
      n.vy *= scale;
    }
    if (spdSq > maxSpeedSq) maxSpeedSq = spdSq;

    n.x += n.vx;
    n.y += n.vy;
  }

  state.alpha *= 0.99;
  return state.alpha > 0.008 && maxSpeedSq > 0.02;
}

/** Run a fast initial burst of simulation ticks so frame 1 is already unfolded. */
export function warmUpSimulation(
  nodes: GraphNode[],
  edges: GraphEdge[],
  state: SimState,
  timeBudgetMs = 45,
): void {
  const maxSteps = nodes.length <= 250 ? 110 : nodes.length <= 600 ? 60 : 35;
  const start = typeof performance !== "undefined" ? performance.now() : Date.now();
  for (let i = 0; i < maxSteps; i++) {
    const moving = stepSimulation(nodes, edges, state);
    if (!moving) break;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - start > timeBudgetMs) break;
  }
}

// ─── Camera auto-fit ────────────────────────────────────────────────────────

export function computeFitTransform(
  nodes: GraphNode[],
  width: number,
  height: number,
  padding = 48,
): FitTransform {
  if (nodes.length === 0 || width <= 0 || height <= 0) {
    return { panX: 0, panY: 0, zoom: 1 };
  }

  // If there are linked nodes AND orphans, frame around the linked core when
  // orphans would otherwise make the linked graph tiny, else frame everything.
  const linked = nodes.filter((n) => n.degree > 0);
  const targetNodes = linked.length >= 2 && nodes.length > linked.length * 3 ? linked : nodes;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of targetNodes) {
    const r = nodeRadius(n) + 12;
    if (n.x - r < minX) minX = n.x - r;
    if (n.x + r > maxX) maxX = n.x + r;
    if (n.y - r < minY) minY = n.y - r;
    if (n.y + r > maxY) maxY = n.y + r;
  }

  const spanX = Math.max(maxX - minX, 80);
  const spanY = Math.max(maxY - minY, 80);
  const availW = Math.max(width - padding * 2, 100);
  const availH = Math.max(height - padding * 2, 100);

  const zoom = Math.min(Math.max(Math.min(availW / spanX, availH / spanY), 0.08), 2.0);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;

  return {
    panX: -cx * zoom,
    panY: -cy * zoom,
    zoom,
  };
}
