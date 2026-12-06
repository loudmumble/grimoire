import { describe, it, expect } from "vitest";
import {
  emptyCanvasDocument,
  parseCanvasJson,
  serializeCanvasJson,
  addCanvasNode,
  updateCanvasNode,
  deleteCanvasNode,
  addCanvasEdge,
  getNodeAnchor,
} from "../canvas/jsonCanvas";

describe("JSON Canvas 1.0 Parser, Serializer & Graph Operations", () => {
  it("round-trips valid JSON Canvas 1.0 nodes and edges cleanly", () => {
    let doc = emptyCanvasDocument();
    doc = addCanvasNode(doc, { id: "n1", type: "text", text: "Idea A", x: 0, y: 0, width: 200, height: 100 });
    doc = addCanvasNode(doc, { id: "n2", type: "file", file: "Projects/roadmap.md", x: 300, y: 0, width: 240, height: 120 });
    doc = addCanvasEdge(doc, { id: "e1", fromNode: "n1", fromSide: "right", toNode: "n2", toSide: "left", toEnd: "arrow" });

    const serialized = serializeCanvasJson(doc);
    const parsed = parseCanvasJson(serialized);
    expect(parsed.nodes).toHaveLength(2);
    expect(parsed.edges).toHaveLength(1);
    expect(parsed.edges[0].fromNode).toBe("n1");
  });

  it("updates nodes, removes connected edges when deleting a node, and computes anchors", () => {
    let doc = emptyCanvasDocument();
    doc = addCanvasNode(doc, { id: "n1", type: "text", text: "A", x: 10, y: 20, width: 100, height: 60 });
    doc = addCanvasNode(doc, { id: "n2", type: "group", label: "Cluster", x: 200, y: 20, width: 300, height: 200 });
    doc = addCanvasEdge(doc, { id: "e1", fromNode: "n1", toNode: "n2" });

    expect(getNodeAnchor(doc.nodes[0], "right")).toEqual({ x: 110, y: 50 });
    doc = updateCanvasNode(doc, "n1", { x: 50 });
    expect(doc.nodes[0].x).toBe(50);

    doc = deleteCanvasNode(doc, "n1");
    expect(doc.nodes).toHaveLength(1);
    expect(doc.edges).toHaveLength(0);
  });

  it("recovers gracefully from invalid JSON and drops edges pointing to missing nodes", () => {
    expect(parseCanvasJson("{broken")).toEqual({ nodes: [], edges: [] });
    const partial = parseCanvasJson(JSON.stringify({
      nodes: [{ id: "a", type: "text", text: "ok", x: 0, y: 0, width: 100, height: 80 }],
      edges: [{ id: "orphan", fromNode: "a", toNode: "missing" }],
    }));
    expect(partial.nodes).toHaveLength(1);
    expect(partial.edges).toHaveLength(0);
  });
});
