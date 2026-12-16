import { describe, expect, it } from "vitest";

import { FEDERATED_RRF_K, mergeFederatedLists } from "../../../../../src/core/domains/explore/federation/index.js";

interface Row {
  id: string;
  relativePath?: string;
  startLine?: number;
  endLine?: number;
}

const locate = (r: Row) => ({ relativePath: r.relativePath, startLine: r.startLine, endLine: r.endLine });
const row = (id: string, relativePath?: string, startLine?: number, endLine?: number): Row => ({
  id,
  relativePath,
  startLine,
  endLine,
});
const list = (collection: string, rows: Row[], project = "p") => ({ target: { project, collection }, rows });

describe("mergeFederatedLists", () => {
  it("uses k = 60", () => {
    expect(FEDERATED_RRF_K).toBe(60);
  });

  it("sums contributions of a row collapsed across lists (rank 1 in A, rank 3 in B)", () => {
    const a = list("A", [row("a1", "x.ts", 1, 10), row("a2", "y.ts", 1, 5), row("a3", "z.ts", 1, 5)]);
    const b = list("B", [row("b1", "q.ts", 1, 5), row("b2", "r.ts", 1, 5), row("b3", "x.ts", 5, 15)]);
    const merged = mergeFederatedLists([a, b], locate, 10);
    const top = merged[0];
    expect(top.row.id).toBe("a1");
    expect(top.fusedScore).toBeCloseTo(1 / 61 + 1 / 63, 12);
    expect(top.collections).toEqual(["A", "B"]);
    expect(top.collection).toBe("A");
    expect(top.project).toBe("p");
  });

  it("keeps the best-ranked row of the collapsed pair, even from a later list", () => {
    const a = list("A", [row("a1", "q.ts", 1, 5), row("a2", "x.ts", 1, 10)]);
    const b = list("B", [row("b1", "x.ts", 5, 15)]);
    const merged = mergeFederatedLists([a, b], locate, 10);
    const x = merged.find((m) => m.row.id === "b1");
    expect(x).toBeDefined();
    expect(x?.collection).toBe("B");
    expect(x?.fusedScore).toBeCloseTo(1 / 62 + 1 / 61, 12);
    expect(x?.collections).toEqual(["A", "B"]);
    expect(merged[0].row.id).toBe("b1");
  });

  it("breaks rank ties in favour of the earlier list", () => {
    const a = list("A", [row("a1", "x.ts", 1, 10)]);
    const b = list("B", [row("b1", "x.ts", 5, 15)]);
    const merged = mergeFederatedLists([a, b], locate, 10);
    expect(merged).toHaveLength(1);
    expect(merged[0].row.id).toBe("a1");
    expect(merged[0].fusedScore).toBeCloseTo(2 / 61, 12);
  });

  it("does not collapse adjacent ranges (1-10 and 11-20)", () => {
    const a = list("A", [row("a1", "x.ts", 1, 10)]);
    const b = list("B", [row("b1", "x.ts", 11, 20)]);
    expect(mergeFederatedLists([a, b], locate, 10)).toHaveLength(2);
  });

  it("collapses ranges that share a line (1-10 and 10-20)", () => {
    const a = list("A", [row("a1", "x.ts", 1, 10)]);
    const b = list("B", [row("b1", "x.ts", 10, 20)]);
    expect(mergeFederatedLists([a, b], locate, 10)).toHaveLength(1);
  });

  it("does not collapse the same range in different files", () => {
    const a = list("A", [row("a1", "x.ts", 1, 10)]);
    const b = list("B", [row("b1", "y.ts", 1, 10)]);
    expect(mergeFederatedLists([a, b], locate, 10)).toHaveLength(2);
  });

  it("never collapses rows without relativePath", () => {
    const a = list("A", [row("a1"), row("a2")]);
    const b = list("B", [row("b1")]);
    expect(mergeFederatedLists([a, b], locate, 10)).toHaveLength(3);
  });

  it("sorts by fused score descending, ties by first appearance", () => {
    const a = list("A", [row("a1", "a.ts", 1, 2), row("a2", "b.ts", 1, 2)]);
    const b = list("B", [row("b1", "c.ts", 1, 2), row("b2", "b.ts", 1, 2)]);
    const merged = mergeFederatedLists([a, b], locate, 10);
    expect(merged.map((m) => m.row.id)).toEqual(["a2", "a1", "b1"]);
    expect(merged[0].fusedScore).toBeCloseTo(1 / 62 + 1 / 62, 12);
  });

  it("cuts to limit", () => {
    const a = list("A", [row("a1", "a.ts", 1, 2), row("a2", "b.ts", 1, 2), row("a3", "c.ts", 1, 2)]);
    const merged = mergeFederatedLists([a], locate, 2);
    expect(merged.map((m) => m.row.id)).toEqual(["a1", "a2"]);
  });

  it("returns an empty array for no lists", () => {
    expect(mergeFederatedLists([], locate, 5)).toEqual([]);
  });
});
