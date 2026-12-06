/**
 * Open JSON Canvas 1.0 (https://jsoncanvas.org/spec/1.0/) parser, serializer,
 * and pure immutable graph helpers — 100% file-compatible with Obsidian `.canvas`.
 */

export type CanvasSide = "top" | "right" | "bottom" | "left";
export type CanvasEnd = "none" | "arrow";

export interface CanvasNodeBase {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

export interface CanvasTextNode extends CanvasNodeBase {
  type: "text";
  text: string;
}

export interface CanvasFileNode extends CanvasNodeBase {
  type: "file";
  file: string;
  subpath?: string;
}

export interface CanvasLinkNode extends CanvasNodeBase {
  type: "link";
  url: string;
}

export interface CanvasGroupNode extends CanvasNodeBase {
  type: "group";
  label?: string;
}

export type CanvasNode =
  | CanvasTextNode
  | CanvasFileNode
  | CanvasLinkNode
  | CanvasGroupNode;

export interface CanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: CanvasSide;
  fromEnd?: CanvasEnd;
  toNode: string;
  toSide?: CanvasSide;
  toEnd?: CanvasEnd;
  color?: string;
  label?: string;
}

export interface CanvasDocument {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export function createCanvasId(): string {
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
}

export function emptyCanvasDocument(): CanvasDocument {
  return { nodes: [], edges: [] };
}

/**
 * Safely parse raw JSON Canvas 1.0 text; returns an empty document on blank
 * or invalid JSON rather than throwing.
 */
export function parseCanvasJson(raw: string): CanvasDocument {
  if (!raw || !raw.trim()) return emptyCanvasDocument();
  try {
    const parsed = JSON.parse(raw) as Partial<CanvasDocument>;
    const nodes = Array.isArray(parsed.nodes)
      ? parsed.nodes.filter(
          (n): n is CanvasNode =>
            Boolean(n) &&
            typeof n === "object" &&
            typeof n.id === "string" &&
            typeof n.x === "number" &&
            typeof n.y === "number" &&
            typeof n.width === "number" &&
            typeof n.height === "number" &&
            (n.type === "text" || n.type === "file" || n.type === "link" || n.type === "group"),
        )
      : [];
    const nodeIds = new Set(nodes.map((n) => n.id));
    const edges = Array.isArray(parsed.edges)
      ? parsed.edges.filter(
          (e): e is CanvasEdge =>
            Boolean(e) &&
            typeof e === "object" &&
            typeof e.id === "string" &&
            typeof e.fromNode === "string" &&
            typeof e.toNode === "string" &&
            nodeIds.has(e.fromNode) &&
            nodeIds.has(e.toNode),
        )
      : [];
    return { nodes, edges };
  } catch {
    return emptyCanvasDocument();
  }
}

export function serializeCanvasJson(doc: CanvasDocument): string {
  return JSON.stringify({ nodes: doc.nodes, edges: doc.edges }, null, 2) + "\n";
}

export function addCanvasNode(doc: CanvasDocument, node: CanvasNode): CanvasDocument {
  return { ...doc, nodes: [...doc.nodes, node] };
}

export function updateCanvasNode(
  doc: CanvasDocument,
  id: string,
  patch: Partial<CanvasNode>,
): CanvasDocument {
  return {
    ...doc,
    nodes: doc.nodes.map((n) => (n.id === id ? ({ ...n, ...patch } as CanvasNode) : n)),
  };
}

export function deleteCanvasNode(doc: CanvasDocument, id: string): CanvasDocument {
  return {
    nodes: doc.nodes.filter((n) => n.id !== id),
    edges: doc.edges.filter((e) => e.fromNode !== id && e.toNode !== id),
  };
}

export function addCanvasEdge(doc: CanvasDocument, edge: CanvasEdge): CanvasDocument {
  if (edge.fromNode === edge.toNode) return doc;
  const dup = doc.edges.some(
    (e) => e.fromNode === edge.fromNode && e.toNode === edge.toNode,
  );
  if (dup) return doc;
  return { ...doc, edges: [...doc.edges, edge] };
}

export function deleteCanvasEdge(doc: CanvasDocument, id: string): CanvasDocument {
  return { ...doc, edges: doc.edges.filter((e) => e.id !== id) };
}

export function getNodeAnchor(node: CanvasNode, side: CanvasSide = "right"): { x: number; y: number } {
  switch (side) {
    case "top":
      return { x: node.x + node.width / 2, y: node.y };
    case "bottom":
      return { x: node.x + node.width / 2, y: node.y + node.height };
    case "left":
      return { x: node.x, y: node.y + node.height / 2 };
    case "right":
    default:
      return { x: node.x + node.width, y: node.y + node.height / 2 };
  }
}
