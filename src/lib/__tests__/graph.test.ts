import { describe, it, expect } from "vitest";
import type { Note } from "@/store";
import { extractNoteMeta, type NoteMeta } from "@/lib/noteMeta";
import {
  buildVaultGraph,
  createSimState,
  stepSimulation,
  warmUpSimulation,
  computeFitTransform,
} from "@/lib/graph";

function makeNote(path: string, content = "", updatedAt = 1000): Note {
  const filename = path.split("/").pop() ?? path;
  const title = filename.replace(/\.(md|markdown)$/i, "");
  return {
    id: path,
    title,
    path,
    content,
    tags: [],
    createdAt: updatedAt,
    updatedAt,
    wordCount: 0,
  };
}

describe("buildVaultGraph — link extraction & resolution", () => {
  it("resolves wikilinks from noteMeta without requiring note content to be loaded", () => {
    const notes = [
      makeNote("Hub.md"),
      makeNote("Projects/Alpha.md"),
      makeNote("Projects/Sub/Beta.md"),
      makeNote("Notes/My Note.md"),
      makeNote("Notes/Gamma.md"),
      makeNote("Notes/Delta.md"),
    ];

    const noteMeta = new Map<string, NoteMeta>([
      [
        "Hub.md",
        extractNoteMeta(
          [
            "---",
            'parent: "[[Gamma]]"',
            "related:",
            '  - "[[Delta#Overview|delta]]"',
            "---",
            "See [[Alpha]], [[Sub/Beta]], [[Notes/My Note.md]], [[Gamma^b1]], ![[Alpha|embed]].",
          ].join("\n"),
        ),
      ],
      [
        "Projects/Alpha.md",
        extractNoteMeta("Back to [Hub](../Hub.md#top) and [My Note](../Notes/My%20Note.md) and [[PX]]."),
      ],
      [
        "Notes/Delta.md",
        extractNoteMeta("---\ntitle: Project X\naliases: [PX, Delta Alias]\n---\nBody"),
      ],
    ]);

    const graph = buildVaultGraph({
      notes,
      noteMeta,
      noteContent: new Map(),
      starredNoteIds: [],
      graphNodeLimit: 1000,
    });

    const edgeKeys = new Set(graph.edges.map((e) => [e.source, e.target].sort().join(" <-> ")));
    expect(edgeKeys).toContain("Hub.md <-> Projects/Alpha.md");
    expect(edgeKeys).toContain("Hub.md <-> Projects/Sub/Beta.md");
    expect(edgeKeys).toContain("Hub.md <-> Notes/My Note.md");
    expect(edgeKeys).toContain("Hub.md <-> Notes/Gamma.md");
    expect(edgeKeys).toContain("Hub.md <-> Notes/Delta.md");
    expect(edgeKeys).toContain("Notes/My Note.md <-> Projects/Alpha.md");
    expect(edgeKeys).toContain("Notes/Delta.md <-> Projects/Alpha.md"); // resolved via alias PX!

    // Hub <-> Alpha is bidirectional
    const hubAlpha = graph.edges.find(
      (e) =>
        (e.source === "Hub.md" && e.target === "Projects/Alpha.md") ||
        (e.source === "Projects/Alpha.md" && e.target === "Hub.md"),
    );
    expect(hubAlpha?.bidirectional).toBe(true);
    expect(graph.orphanCount).toBe(0);
  });

  it("disambiguates duplicate note titles by preferring the same folder", () => {
    const notes = [
      makeNote("Work/Index.md"),
      makeNote("Work/Spec.md"),
      makeNote("Personal/Index.md"),
      makeNote("Personal/Journal.md"),
    ];
    const noteMeta = new Map<string, NoteMeta>([
      ["Work/Spec.md", extractNoteMeta("See [[Index]]")],
      ["Personal/Journal.md", extractNoteMeta("See [[Index]]")],
    ]);

    const graph = buildVaultGraph({
      notes,
      noteMeta,
      noteContent: new Map(),
      starredNoteIds: [],
      graphNodeLimit: 1000,
    });

    const edgeKeys = new Set(graph.edges.map((e) => [e.source, e.target].sort().join(" <-> ")));
    expect(edgeKeys).toEqual(
      new Set([
        "Work/Index.md <-> Work/Spec.md",
        "Personal/Index.md <-> Personal/Journal.md",
      ]),
    );
  });

  it("supports live unsaved noteContent edits, Windows backslash paths, and ignores non-markdown & attachment files", () => {
    const notes = [
      makeNote("A.md"),
      makeNote("Folder/B.md"),
      makeNote("attachments/Doc.md"),
      makeNote("diagram.png"),
      makeNote("paper.pdf"),
    ];

    const noteContent = new Map<string, string>([
      ["A.md", "Links to [[Folder\\B]] and [[Doc]] and [[diagram.png]] and [Web](https://example.com)"],
    ]);

    const graph = buildVaultGraph({
      notes,
      noteMeta: new Map(),
      noteContent,
      starredNoteIds: [],
      defaultAttachmentFolder: "attachments",
      graphNodeLimit: 1000,
    });

    expect(graph.nodes.map((n) => n.id).sort()).toEqual(["A.md", "Folder/B.md"]);
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({ source: "A.md", target: "Folder/B.md" });
  });

  it("preserves high-degree hubs when graphNodeLimit caps the vault", () => {
    const notes: Note[] = [];
    const noteMeta = new Map<string, NoteMeta>();

    // Old hub (updatedAt = 10) linked by 5 notes
    notes.push(makeNote("OldHub.md", "", 10));
    for (let i = 0; i < 5; i++) {
      const id = `Leaf${i}.md`;
      notes.push(makeNote(id, "", 20 + i));
      noteMeta.set(id, extractNoteMeta("[[OldHub]]"));
    }
    // 20 brand-new orphan notes (updatedAt = 5000+)
    for (let i = 0; i < 20; i++) {
      notes.push(makeNote(`Orphan${i}.md`, "", 5000 + i));
    }

    const graph = buildVaultGraph({
      notes,
      noteMeta,
      noteContent: new Map(),
      starredNoteIds: [],
      graphNodeLimit: 6,
    });

    const ids = new Set(graph.nodes.map((n) => n.id));
    expect(ids.has("OldHub.md")).toBe(true);
    expect(graph.edges.length).toBe(5);
  });

  it("filters orphans when showOrphans is false and builds N-hop local graphs", () => {
    const notes = [
      makeNote("Center.md"),
      makeNote("Hop1.md"),
      makeNote("Hop2.md"),
      makeNote("Hop3.md"),
      makeNote("Orphan.md"),
    ];
    const noteMeta = new Map<string, NoteMeta>([
      ["Center.md", extractNoteMeta("[[Hop1]]")],
      ["Hop1.md", extractNoteMeta("[[Hop2]]")],
      ["Hop2.md", extractNoteMeta("[[Hop3]]")],
    ]);

    const noOrphans = buildVaultGraph({
      notes,
      noteMeta,
      noteContent: new Map(),
      starredNoteIds: [],
      graphNodeLimit: 100,
      showOrphans: false,
    });
    expect(noOrphans.nodes.map((n) => n.id).sort()).toEqual(["Center.md", "Hop1.md", "Hop2.md", "Hop3.md"]);
    expect(noOrphans.orphanCount).toBe(1);

    const local1 = buildVaultGraph({
      notes,
      noteMeta,
      noteContent: new Map(),
      starredNoteIds: [],
      graphNodeLimit: 100,
      localCenterId: "Center.md",
      localDepth: 1,
    });
    expect(local1.nodes.map((n) => n.id).sort()).toEqual(["Center.md", "Hop1.md"]);

    const local2 = buildVaultGraph({
      notes,
      noteMeta,
      noteContent: new Map(),
      starredNoteIds: [],
      graphNodeLimit: 100,
      localCenterId: "Center.md",
      localDepth: 2,
    });
    expect(local2.nodes.map((n) => n.id).sort()).toEqual(["Center.md", "Hop1.md", "Hop2.md"]);
  });
});

describe("force-directed graph topology & physics", () => {
  it("separates distinct connected clusters and keeps orphans outside the linked core", () => {
    const notes: Note[] = [];
    const noteMeta = new Map<string, NoteMeta>();

    // Cluster A: HubA + 6 spokes
    notes.push(makeNote("HubA.md"));
    for (let i = 0; i < 6; i++) {
      notes.push(makeNote(`A${i}.md`));
      noteMeta.set(`A${i}.md`, extractNoteMeta("[[HubA]]"));
    }

    // Cluster B: HubB + 6 spokes
    notes.push(makeNote("HubB.md"));
    for (let i = 0; i < 6; i++) {
      notes.push(makeNote(`B${i}.md`));
      noteMeta.set(`B${i}.md`, extractNoteMeta("[[HubB]]"));
    }

    // 15 orphans
    for (let i = 0; i < 15; i++) {
      notes.push(makeNote(`Orphan${i}.md`));
    }

    const graph = buildVaultGraph({
      notes,
      noteMeta,
      noteContent: new Map(),
      starredNoteIds: [],
      graphNodeLimit: 100,
    });

    const sim = createSimState(graph.linkedRadius);
    for (let i = 0; i < 120; i++) {
      stepSimulation(graph.nodes, graph.edges, sim);
    }

    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const hubA = byId.get("HubA.md")!;
    const hubB = byId.get("HubB.md")!;

    // Average spoke-to-hub distance inside Cluster A
    let avgIntraA = 0;
    for (let i = 0; i < 6; i++) {
      const a = byId.get(`A${i}.md`)!;
      avgIntraA += Math.hypot(a.x - hubA.x, a.y - hubA.y);
    }
    avgIntraA /= 6;

    // Inter-cluster distance between HubA and HubB must be much larger than intra-cluster link length
    const interClusterDist = Math.hypot(hubA.x - hubB.x, hubA.y - hubB.y);
    expect(interClusterDist).toBeGreaterThan(avgIntraA * 1.8);

    // Orphans must stay outside the linked clusters instead of invading the center ball
    const maxLinkedR = Math.max(
      ...graph.nodes.filter((n) => n.degree > 0).map((n) => Math.hypot(n.x, n.y)),
    );
    const minOrphanR = Math.min(
      ...graph.nodes.filter((n) => n.degree === 0).map((n) => Math.hypot(n.x, n.y)),
    );
    expect(minOrphanR).toBeGreaterThan(maxLinkedR * 0.9);
  });

  it("handles larger graphs (220 nodes) via Barnes-Hut quadtree without NaN and computes a valid fit transform", () => {
    const notes: Note[] = [];
    const noteMeta = new Map<string, NoteMeta>();

    // 4 hubs with 30 leaves each + bridges + 96 orphans = 220 nodes
    for (let h = 0; h < 4; h++) {
      notes.push(makeNote(`Hub${h}.md`));
      if (h > 0) noteMeta.set(`Hub${h}.md`, extractNoteMeta(`[[Hub${h - 1}]]`));
      for (let k = 0; k < 30; k++) {
        const id = `H${h}_N${k}.md`;
        notes.push(makeNote(id));
        noteMeta.set(id, extractNoteMeta(`[[Hub${h}]]`));
      }
    }
    for (let i = 0; i < 96; i++) {
      notes.push(makeNote(`Solo${i}.md`));
    }

    const graph = buildVaultGraph({
      notes,
      noteMeta,
      noteContent: new Map(),
      starredNoteIds: [],
      graphNodeLimit: 500,
    });

    const sim = createSimState(graph.linkedRadius);
    warmUpSimulation(graph.nodes, graph.edges, sim, 100);

    for (const n of graph.nodes) {
      expect(Number.isFinite(n.x)).toBe(true);
      expect(Number.isFinite(n.y)).toBe(true);
    }

    const fit = computeFitTransform(graph.nodes, 900, 600);
    expect(fit.zoom).toBeGreaterThan(0.05);
    expect(fit.zoom).toBeLessThanOrEqual(2.0);
    expect(Number.isFinite(fit.panX)).toBe(true);
    expect(Number.isFinite(fit.panY)).toBe(true);
  });
});
