import { describe, expect, it } from "vitest";

import { personalizedPageRank, type WeightedEdge } from "../../scripts/lib/kv08a/ppr.js";
import { pageRank } from "../../src/core/primitives/graph/page-rank.js";

function undirected(pairs: readonly [string, string, number?][]): WeightedEdge[] {
  return pairs.flatMap(([a, b, w = 1]) => [
    { from: a, to: b, weight: w },
    { from: b, to: a, weight: w },
  ]);
}

function sum(scores: Map<string, number>): number {
  let total = 0;
  for (const v of scores.values()) total += v;
  return total;
}

function score(scores: Map<string, number>, node: string): number {
  const v = scores.get(node);
  if (v === undefined) throw new Error(`no score for ${node}`);
  return v;
}

const TIGHT = { tolerance: 1e-12, maxIterations: 1000 };

describe("kv08a personalizedPageRank", () => {
  it("returns scores that sum to 1", () => {
    const nodes = ["a", "b", "c", "d", "e"];
    const edges = undirected([
      ["a", "b", 2],
      ["b", "c"],
      ["c", "d", 0.5],
      ["d", "e"],
    ]);
    const { scores } = personalizedPageRank(nodes, edges, new Map([["a", 1]]), TIGHT);
    expect(scores.size).toBe(5);
    expect(sum(scores)).toBeCloseTo(1, 10);
  });

  it("biases rank toward the seed: a node near the seed outranks its symmetric twin far from it", () => {
    // Path a - b - c - d - e, seeded at a. b and d are structurally symmetric
    // (both degree 2, mirror positions); only seed proximity separates them.
    const nodes = ["a", "b", "c", "d", "e"];
    const edges = undirected([
      ["a", "b"],
      ["b", "c"],
      ["c", "d"],
      ["d", "e"],
    ]);
    const { scores } = personalizedPageRank(nodes, edges, new Map([["a", 1]]), TIGHT);
    expect(score(scores, "b")).toBeGreaterThan(score(scores, "d"));
    expect(score(scores, "a")).toBeGreaterThan(score(scores, "e"));
  });

  it("redistributes dangling mass over the seed vector, not uniformly", () => {
    // s -> t -> sink, plus isolated x. Uniform dangling redistribution would
    // give x a positive score; seed-vector redistribution gives it zero and
    // returns sink's mass to s.
    const nodes = ["s", "t", "sink", "x"];
    const edges: WeightedEdge[] = [
      { from: "s", to: "t", weight: 1 },
      { from: "t", to: "sink", weight: 1 },
    ];
    const d = 0.85;
    const { scores, converged } = personalizedPageRank(nodes, edges, new Map([["s", 1]]), {
      ...TIGHT,
      damping: d,
    });
    expect(converged).toBe(true);
    expect(score(scores, "x")).toBe(0);
    expect(sum(scores)).toBeCloseTo(1, 10);
    // Closed form: t = d*s, sink = d*t, s = (1-d) + d*sink (all sink mass
    // returns to s) => s = (1-d) / (1 - d^3).
    const s = (1 - d) / (1 - d ** 3);
    expect(score(scores, "s")).toBeCloseTo(s, 9);
    expect(score(scores, "t")).toBeCloseTo(d * s, 9);
    expect(score(scores, "sink")).toBeCloseTo(d * d * s, 9);
  });

  it("falls back to uniform PageRank on empty or all-zero seeds and matches production pageRank", () => {
    const nodes = ["a", "b", "c", "d"];
    const edges: WeightedEdge[] = [
      { from: "a", to: "b", weight: 1 },
      { from: "a", to: "c", weight: 3 },
      { from: "b", to: "c", weight: 1 },
      { from: "c", to: "a", weight: 2 },
      { from: "c", to: "d", weight: 1 },
      // d is dangling
    ];
    const adjacency = new Map<string, string[]>();
    const weights = new Map<string, number[]>();
    for (const e of edges) {
      adjacency.set(e.from, [...(adjacency.get(e.from) ?? []), e.to]);
      weights.set(e.from, [...(weights.get(e.from) ?? []), e.weight]);
    }
    const prod = pageRank(adjacency, { weights, epsilon: 1e-12, maxIterations: 1000 });
    for (const seeds of [new Map<string, number>(), new Map([["a", 0]])]) {
      const { scores } = personalizedPageRank(nodes, edges, seeds, TIGHT);
      for (const n of nodes) expect(score(scores, n)).toBeCloseTo(score(prod.ranks, n), 9);
    }
  });

  it("ignores seed ids that are not graph nodes", () => {
    const nodes = ["a", "b", "c"];
    const edges = undirected([
      ["a", "b"],
      ["b", "c"],
    ]);
    const clean = personalizedPageRank(nodes, edges, new Map([["a", 1]]), TIGHT);
    const noisy = personalizedPageRank(
      nodes,
      edges,
      new Map([
        ["a", 1],
        ["ghost", 5],
      ]),
      TIGHT,
    );
    expect(noisy.scores.has("ghost")).toBe(false);
    for (const n of nodes) expect(score(noisy.scores, n)).toBeCloseTo(score(clean.scores, n), 12);
    // Only-unknown seeds degrade to the uniform fallback.
    const onlyGhost = personalizedPageRank(nodes, edges, new Map([["ghost", 1]]), TIGHT);
    const uniform = personalizedPageRank(nodes, edges, new Map(), TIGHT);
    for (const n of nodes) expect(score(onlyGhost.scores, n)).toBeCloseTo(score(uniform.scores, n), 12);
  });

  it("reports convergence on a cycle and non-convergence when iterations are capped", () => {
    const nodes = ["a", "b", "c"];
    const edges: WeightedEdge[] = [
      { from: "a", to: "b", weight: 1 },
      { from: "b", to: "c", weight: 1 },
      { from: "c", to: "a", weight: 1 },
    ];
    const seeds = new Map([["a", 1]]);
    const ok = personalizedPageRank(nodes, edges, seeds, { tolerance: 1e-10, maxIterations: 1000 });
    expect(ok.converged).toBe(true);
    expect(ok.iterations).toBeGreaterThan(1);
    expect(ok.iterations).toBeLessThan(1000);
    const capped = personalizedPageRank(nodes, edges, seeds, { tolerance: 1e-15, maxIterations: 2 });
    expect(capped.converged).toBe(false);
    expect(capped.iterations).toBe(2);
  });

  it("returns an empty converged result for an empty graph", () => {
    const r = personalizedPageRank([], [], new Map([["a", 1]]));
    expect(r).toEqual({ scores: new Map(), iterations: 0, converged: true });
  });
});
