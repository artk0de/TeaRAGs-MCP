import { describe, expect, it } from "vitest";

import type { DocEdge } from "../../scripts/lib/kv08a/doc-edges-core.js";
import type { DocSection } from "../../scripts/lib/kv08a/doc-sections.js";
import {
  bootstrapMeanCI,
  buildDocLinkGraph,
  buildHierarchyEdges,
  buildKnnEdges,
  buildSharedCodeEdges,
  combineDocGraphEdgeKinds,
  dropHeldOutLinkEdges,
  headingSlug,
  rankAll,
  rankOfTarget,
  retrievalMetrics,
  seededSample,
} from "../../scripts/lib/kv08a/ppr-eval-core.js";

function section(pointId: string, relativePath: string, headingPath: string[], startLine: number): DocSection {
  return {
    pointId,
    relativePath,
    symbolId: `doc:${pointId}`,
    headingPath,
    startLine,
    endLine: startLine + 5,
    text: "",
  };
}

function docEdge(over: Partial<DocEdge>): DocEdge {
  return {
    kind: "link",
    sourcePointId: "s",
    sourcePath: "a.md",
    sourceHeading: "",
    mention: "m",
    targetKind: "doc",
    target: "b.md",
    candidates: 1,
    resolution: "exact",
    ...over,
  };
}

const pairsOf = (edges: { from: string; to: string }[]): string[] => edges.map((e) => `${e.from}>${e.to}`).sort();

describe("headingSlug", () => {
  it("lowercases, drops punctuation and joins words with hyphens (GitHub anchors)", () => {
    expect(headingSlug("Search Cascade: the `find_symbol` Row!")).toBe("search-cascade-the-find_symbol-row");
    expect(headingSlug("  Two  Spaces ")).toBe("two--spaces");
  });
});

describe("buildHierarchyEdges", () => {
  const sections = [
    section("pre", "a.md", [], 1),
    section("h1", "a.md", ["Top"], 3),
    section("c1", "a.md", ["Top", "Child one"], 10),
    section("c2", "a.md", ["Top", "Child two"], 20),
    section("g1", "a.md", ["Top", "Child two", "Grand"], 30),
    section("o1", "b.md", ["Other"], 1),
  ];

  it("links each section to its nearest existing ancestor and to its adjacent sibling, both directions", () => {
    const edges = buildHierarchyEdges(sections);
    expect(pairsOf(edges)).toEqual(
      ["pre>h1", "h1>pre", "h1>c1", "c1>h1", "h1>c2", "c2>h1", "c2>g1", "g1>c2", "c1>c2", "c2>c1"].sort(),
    );
  });

  it("never crosses files", () => {
    const edges = buildHierarchyEdges(sections);
    expect(edges.some((e) => e.from === "o1" || e.to === "o1")).toBe(false);
  });

  it("falls back to a shallower ancestor when the direct parent heading has no section of its own", () => {
    const edges = buildHierarchyEdges([
      section("t", "x.md", ["T"], 1),
      section("deep", "x.md", ["T", "Gone", "Deep"], 9),
    ]);
    expect(pairsOf(edges)).toEqual(["deep>t", "t>deep"]);
  });
});

describe("buildDocLinkGraph", () => {
  const sections = [
    section("s1", "a.md", ["A"], 1),
    section("t0", "b.md", ["B"], 1),
    section("t1", "b.md", ["B", "Install Steps"], 10),
  ];

  it("resolves an anchored doc link to the section whose heading slug matches, else to the file's first section", () => {
    const graph = buildDocLinkGraph(sections, [
      docEdge({ sourcePointId: "s1", target: "b.md#install-steps" }),
      docEdge({ sourcePointId: "s1", target: "b.md#missing", mention: "x" }),
      docEdge({ sourcePointId: "s1", target: "b.md", mention: "y" }),
    ]);
    expect(graph.pairs.map((p) => `${p.source}>${p.target}`).sort()).toEqual(["s1>t0", "s1>t1"]);
    expect(pairsOf(graph.edges)).toEqual(["s1>t0", "s1>t1", "t0>s1", "t1>s1"]);
  });

  it("ignores code links, symbol edges, unknown sources and targets with no section", () => {
    const graph = buildDocLinkGraph(sections, [
      docEdge({ sourcePointId: "s1", targetKind: "file", target: "src/x.ts" }),
      docEdge({ sourcePointId: "s1", kind: "symbol", targetKind: "symbol", target: "X#y" }),
      docEdge({ sourcePointId: "nope", target: "b.md" }),
      docEdge({ sourcePointId: "s1", target: "c.md" }),
    ]);
    expect(graph.pairs).toEqual([]);
    expect(graph.edges).toEqual([]);
  });
});

describe("buildSharedCodeEdges", () => {
  it("associates sections hitting the same code target, weight split by the target's document frequency", () => {
    const edges = buildSharedCodeEdges(
      [
        docEdge({ sourcePointId: "a", kind: "symbol", targetKind: "symbol", target: "X#run" }),
        docEdge({ sourcePointId: "b", kind: "symbol", targetKind: "symbol", target: "X#run" }),
        docEdge({ sourcePointId: "c", kind: "symbol", targetKind: "symbol", target: "X#run" }),
        docEdge({ sourcePointId: "a", targetKind: "file", target: "src/x.ts#L3" }),
        docEdge({ sourcePointId: "b", targetKind: "file", target: "src/x.ts" }),
      ],
      { maxDocFrequency: 10, includeAmbiguous: false },
    );
    const weight = (from: string, to: string): number | undefined =>
      edges.find((e) => e.from === from && e.to === to)?.weight;
    expect(weight("a", "b")).toBeCloseTo(1 / 2 + 1);
    expect(weight("a", "c")).toBeCloseTo(1 / 2);
    expect(weight("c", "a")).toBeCloseTo(1 / 2);
  });

  it("drops ambiguous resolutions, doc links, and targets above the document-frequency cap", () => {
    const edges = buildSharedCodeEdges(
      [
        docEdge({ sourcePointId: "a", kind: "symbol", targetKind: "symbol", target: "Y", resolution: "ambiguous" }),
        docEdge({ sourcePointId: "b", kind: "symbol", targetKind: "symbol", target: "Y", resolution: "ambiguous" }),
        docEdge({ sourcePointId: "a", target: "d.md" }),
        docEdge({ sourcePointId: "b", target: "d.md" }),
        docEdge({ sourcePointId: "a", kind: "symbol", targetKind: "symbol", target: "Hub" }),
        docEdge({ sourcePointId: "b", kind: "symbol", targetKind: "symbol", target: "Hub" }),
        docEdge({ sourcePointId: "c", kind: "symbol", targetKind: "symbol", target: "Hub" }),
      ],
      { maxDocFrequency: 2, includeAmbiguous: false },
    );
    expect(edges).toEqual([]);
  });
});

describe("buildKnnEdges", () => {
  it("keeps at most k neighbours at or above the cosine threshold, symmetric, cosine-weighted", () => {
    const ids = ["a", "b", "c", "d"];
    const vectors = [
      [1, 0],
      [0.9, 0.1],
      [0, 1],
      [0.8, 0.2],
    ];
    const edges = buildKnnEdges(ids, vectors, { k: 1, threshold: 0.9 });
    expect(pairsOf(edges)).toEqual(["a>b", "b>a", "b>d", "d>b"]);
    expect(edges.every((e) => e.weight >= 0.9 && e.weight <= 1)).toBe(true);
  });
});

describe("combineDocGraphEdgeKinds", () => {
  it("normalises each kind per source to its kind weight, and a zero weight ablates the kind", () => {
    const combined = combineDocGraphEdgeKinds(
      {
        hierarchy: [
          { from: "a", to: "b", weight: 1 },
          { from: "a", to: "c", weight: 3 },
        ],
        knn: [{ from: "a", to: "d", weight: 0.5 }],
      },
      { hierarchy: 2, knn: 0 },
    );
    expect(combined).toEqual([
      { from: "a", to: "b", weight: 0.5 },
      { from: "a", to: "c", weight: 1.5 },
    ]);
  });
});

describe("dropHeldOutLinkEdges", () => {
  it("removes every link edge between the source and any section of the target's file, both directions", () => {
    const links = [
      { from: "s", to: "t", weight: 1 },
      { from: "t", to: "s", weight: 1 },
      { from: "s", to: "t2", weight: 1 },
      { from: "s", to: "u", weight: 1 },
      { from: "x", to: "t", weight: 1 },
    ];
    expect(pairsOf(dropHeldOutLinkEdges(links, "s", new Set(["t", "t2"])))).toEqual(["s>u", "x>t"]);
  });
});

describe("rankOfTarget / retrievalMetrics", () => {
  it("ranks by score, ties broken by the secondary score, excluded ids skipped", () => {
    const ranking = rankOfTarget(
      ["q", "a", "b", "t"],
      new Map([
        ["q", 9],
        ["a", 1],
        ["b", 0],
        ["t", 0],
      ]),
      new Map([
        ["b", 0.1],
        ["t", 0.5],
      ]),
      "t",
      new Set(["q"]),
    );
    expect(ranking).toBe(2);
  });

  it("rankAll orders every non-excluded id the same way rankOfTarget ranks one", () => {
    const ids = ["q", "a", "b", "t", "z"];
    const primary = new Map([
      ["q", 9],
      ["a", 1],
      ["t", 0],
      ["b", 0],
    ]);
    const secondary = new Map([
      ["b", 0.1],
      ["t", 0.5],
    ]);
    const ranks = rankAll(ids, primary, secondary, new Set(["q"]));
    expect(ranks.has("q")).toBe(false);
    for (const id of ["a", "b", "t", "z"]) {
      expect(ranks.get(id)).toBe(rankOfTarget(ids, primary, secondary, id, new Set(["q"])));
    }
  });

  it("computes recall@k and reciprocal rank", () => {
    expect(retrievalMetrics(3)).toEqual({ recallAt5: 1, recallAt10: 1, reciprocalRank: 1 / 3 });
    expect(retrievalMetrics(7)).toEqual({ recallAt5: 0, recallAt10: 1, reciprocalRank: 1 / 7 });
    expect(retrievalMetrics(null)).toEqual({ recallAt5: 0, recallAt10: 0, reciprocalRank: 0 });
  });
});

describe("seededSample / bootstrapMeanCI", () => {
  it("draws a deterministic subset of the requested size", () => {
    const items = Array.from({ length: 50 }, (_, i) => i);
    const a = seededSample(items, 10, 7);
    expect(a).toHaveLength(10);
    expect(new Set(a).size).toBe(10);
    expect(seededSample(items, 10, 7)).toEqual(a);
    expect(seededSample(items, 100, 7)).toHaveLength(50);
  });

  it("brackets the mean and collapses on a constant sample", () => {
    const flat = bootstrapMeanCI([0.2, 0.2, 0.2], 200, 1);
    expect(flat.mean).toBeCloseTo(0.2);
    expect(flat.lo).toBeCloseTo(0.2);
    expect(flat.hi).toBeCloseTo(0.2);
    const ci = bootstrapMeanCI([0, 1, 0, 1, 1, 0, 1, 0], 500, 1);
    expect(ci.mean).toBeCloseTo(0.5);
    expect(ci.lo).toBeLessThan(0.5);
    expect(ci.hi).toBeGreaterThan(0.5);
  });
});
