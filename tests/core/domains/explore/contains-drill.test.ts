/**
 * `ContainsDrill` (bd tea-rags-mcp-d0z7b.6): `find_symbol(contains:)` end to end
 * over its ports — the literal matcher's hit lines, ONE Qdrant scroll for the
 * chunks of the hit files the tree did not touch, the tree's delta rows for the
 * files it did — folded into member rows with `hitLines`, paged, and budgeted
 * like a `symbols` batch.
 */

import { describe, expect, it, vi } from "vitest";

import {
  CONTAINS_MAX_HITS,
  type LiteralHit,
  type LiteralMatcher,
  type LiteralMatchRequest,
} from "../../../../src/core/contracts/types/literal-match.js";
import { BATCH_FULL_TEXT_CHAR_BUDGET } from "../../../../src/core/contracts/types/symbol-batch.js";
import type { ScrollChunk } from "../../../../src/core/domains/explore/chunk-grouping/types.js";
import { ContainsDrill } from "../../../../src/core/domains/explore/contains-drill.js";
import type { ExploreContext } from "../../../../src/core/domains/explore/strategies/types.js";
import { codeRow, fakeWorkingTreeView } from "./__fixtures__/working-tree-view.js";

function matcherAnswering(hits: LiteralHit[], truncated = false) {
  const match = vi.fn(async (_request: LiteralMatchRequest) => ({ hits, truncated }));
  return { matcher: { match } satisfies LiteralMatcher, match };
}

/** Scroll fake: answers the rows whose path the filter names (keyword MatchAny or text+value pairs). */
function qdrantHolding(rows: ScrollChunk[], keyword = true) {
  const scrollFiltered = vi.fn(async (_c: string, filter: Record<string, any>) => {
    const named = new Set<string>();
    for (const condition of filter.must ?? []) {
      if (condition.key === "relativePathExact") for (const p of condition.match.any) named.add(p);
    }
    for (const branch of filter.should ?? []) {
      for (const condition of branch.must) if (condition.match.value !== undefined) named.add(condition.match.value);
    }
    return rows.filter((row) => named.has(row.payload.relativePath as string));
  });
  return { scrollFiltered, servesRelativePathExact: vi.fn().mockResolvedValue(keyword) };
}

const ctx = (extra: Partial<ExploreContext> = {}): ExploreContext => ({
  collectionName: "code_x",
  limit: 10,
  ...extra,
});

const input = { root: "/tree", literals: ["needle"], ignoreCase: false };

const A = "src/a.ts";
const B = "src/b.ts";

const INDEX = [
  codeRow("a1", { relativePath: A, symbolId: "alpha", startLine: 1, endLine: 10, content: "function alpha() {}" }),
  codeRow("a2", { relativePath: A, symbolId: "beta", startLine: 12, endLine: 20, content: "function beta() {}" }),
  codeRow("b1", { relativePath: B, symbolId: "gamma", startLine: 1, endLine: 30, content: "function gamma() {}" }),
];

describe("ContainsDrill", () => {
  it("asks the matcher for the tree root, literals, pathPattern and the hit cap", async () => {
    const { matcher, match } = matcherAnswering([]);
    const qdrant = qdrantHolding(INDEX);

    await new ContainsDrill(qdrant, matcher).execute(
      { ...input, literals: ["foo", "bar"], ignoreCase: true, pathPattern: "src/**" },
      ctx(),
    );

    expect(match).toHaveBeenCalledWith({
      root: "/tree",
      literals: ["foo", "bar"],
      ignoreCase: true,
      pathPattern: "src/**",
      maxHits: CONTAINS_MAX_HITS,
      withLineText: true,
    });
    expect(qdrant.scrollFiltered).not.toHaveBeenCalled();
  });

  it("answers the enclosing members of clean files from ONE scroll, with hitLines and totals", async () => {
    const { matcher } = matcherAnswering([
      { relativePath: A, line: 3 },
      { relativePath: A, line: 5 },
      { relativePath: A, line: 15 },
      { relativePath: B, line: 7 },
    ]);
    const qdrant = qdrantHolding(INDEX);

    const answer = await new ContainsDrill(qdrant, matcher).execute(input, ctx());

    expect(qdrant.scrollFiltered).toHaveBeenCalledTimes(1);
    expect(answer.rows.map((r) => [r.id, r.payload?.hitLines])).toEqual([
      ["a1", [3, 5]],
      ["a2", [15]],
      ["b1", [7]],
    ]);
    expect(answer.contains).toEqual({ totalHits: 4, totalMembers: 3, truncated: false, uncovered: [] });
  });

  it("names the hit files by text+value pairs when the collection lacks relativePathExact", async () => {
    const { matcher } = matcherAnswering([{ relativePath: B, line: 2 }]);
    const qdrant = qdrantHolding(INDEX, false);

    const answer = await new ContainsDrill(qdrant, matcher).execute(input, ctx());

    expect(answer.rows.map((r) => r.id)).toEqual(["b1"]);
  });

  it("reads a dirty file's members from the tree's delta rows, never the index", async () => {
    const treeRow = codeRow("a-tree", {
      relativePath: A,
      symbolId: "alphaRenamed",
      startLine: 1,
      endLine: 40,
      content: "function alphaRenamed() {}",
    });
    const view = fakeWorkingTreeView({ changed: [A], rows: [treeRow] });
    const { matcher } = matcherAnswering([
      { relativePath: A, line: 33 },
      { relativePath: B, line: 4 },
    ]);
    const qdrant = qdrantHolding(INDEX);

    const answer = await new ContainsDrill(qdrant, matcher).execute(input, ctx({ workingTreeView: view }));

    expect(answer.rows.map((r) => r.id)).toEqual(["a-tree", "b1"]);
    const named = JSON.stringify(qdrant.scrollFiltered.mock.calls.at(-1)?.[1]);
    expect(named).not.toContain(A);
    expect(view.marker.floors).toContain("chunks");
  });

  // Orchestrator contract (WP1/WP2): the matcher reads TRACKED files only unless
  // told which untracked files exist — walking the tree for them costs ~3× on a
  // 51k-file repo. The view does not tell untracked from modified, so the drill
  // names the changed files the index holds no chunk of.
  it("passes changed files the index lacks as untrackedPaths, and their hits reach the answer", async () => {
    const NEW = "src/new.ts";
    const treeRow = codeRow("new-tree", { relativePath: NEW, symbolId: "fresh", startLine: 1, endLine: 9 });
    const view = fakeWorkingTreeView({ changed: [A, NEW], deleted: ["src/gone.ts"], rows: [treeRow] });
    const { matcher, match } = matcherAnswering([{ relativePath: NEW, line: 4 }]);

    const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher).execute(
      input,
      ctx({ workingTreeView: view }),
    );

    expect(match.mock.calls[0][0]).toHaveProperty("untrackedPaths", [NEW]);
    expect(answer.rows.map((r) => r.id)).toEqual(["new-tree"]);
  });

  it("omits untrackedPaths when the tree changed nothing the index lacks", async () => {
    const { matcher, match } = matcherAnswering([]);
    const view = fakeWorkingTreeView({ changed: [A], rows: [] });

    await new ContainsDrill(qdrantHolding(INDEX), matcher).execute(input, ctx({ workingTreeView: view }));
    await new ContainsDrill(qdrantHolding(INDEX), matcher).execute(
      input,
      ctx({ workingTreeView: fakeWorkingTreeView({}) }),
    );

    expect(match.mock.calls[0][0]).not.toHaveProperty("untrackedPaths");
    expect(match.mock.calls[1][0]).not.toHaveProperty("untrackedPaths");
  });

  it("drops index rows of a file the tree deleted", async () => {
    const view = fakeWorkingTreeView({ deleted: [A], rows: [] });
    const { matcher } = matcherAnswering([{ relativePath: A, line: 3 }]);

    const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher).execute(
      input,
      ctx({ workingTreeView: view }),
    );

    expect(answer.rows).toEqual([]);
    expect(answer.contains.uncovered).toEqual([{ relativePath: A, lines: [3] }]);
  });

  it("stamps treeState on index rows of a changed file the view serves from the index", async () => {
    const view = fakeWorkingTreeView({ changed: [B], indexServed: [B] });
    view.touchedPaths = new Set();
    const { matcher } = matcherAnswering([{ relativePath: B, line: 4 }]);

    const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher).execute(
      input,
      ctx({ workingTreeView: view }),
    );

    expect(answer.rows[0].treeState).toBe("modified");
  });

  it("reports hits in files with no chunks as uncovered", async () => {
    const { matcher } = matcherAnswering([
      { relativePath: "config/app.yml", line: 2 },
      { relativePath: "config/app.yml", line: 9 },
      { relativePath: A, line: 3 },
    ]);

    const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher).execute(input, ctx());

    expect(answer.rows.map((r) => r.id)).toEqual(["a1"]);
    expect(answer.contains.uncovered).toEqual([{ relativePath: "config/app.yml", lines: [2, 9] }]);
    expect(answer.contains.totalHits).toBe(3);
  });

  // bd tea-rags-mcp-84flz: a config hit closes without a read — the answer quotes the line.
  it("quotes the matched text of uncovered lines", async () => {
    const { matcher } = matcherAnswering([
      { relativePath: "config/app.yml", line: 2, text: "  needle: true" },
      { relativePath: A, line: 3, text: "needle()" },
    ]);

    const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher).execute(input, ctx());

    expect(answer.contains.uncovered).toEqual([
      { relativePath: "config/app.yml", lines: [2], lineTexts: ["  needle: true"] },
    ]);
  });

  it("counts a line the matcher reported twice once (tracked read + untrackedPaths)", async () => {
    const { matcher } = matcherAnswering([
      { relativePath: A, line: 3 },
      { relativePath: A, line: 3 },
    ]);

    const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher).execute(input, ctx());

    expect(answer.contains.totalHits).toBe(1);
  });

  it("carries the matcher's truncation", async () => {
    const { matcher } = matcherAnswering([{ relativePath: A, line: 3 }], true);

    const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher).execute(input, ctx());

    expect(answer.contains.truncated).toBe(true);
  });

  it("pages members by limit and offset; totals count every member", async () => {
    const { matcher } = matcherAnswering([
      { relativePath: A, line: 3 },
      { relativePath: A, line: 15 },
      { relativePath: B, line: 7 },
    ]);

    const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher).execute(input, ctx({ limit: 1, offset: 1 }));

    expect(answer.rows.map((r) => r.id)).toEqual(["a2"]);
    expect(answer.contains.totalMembers).toBe(3);
  });

  it("keeps only the requested language's files, leaving uncovered hits in", async () => {
    const rows = [...INDEX, codeRow("r1", { relativePath: "lib/c.rb", language: "ruby", startLine: 1, endLine: 9 })];
    const { matcher } = matcherAnswering([
      { relativePath: "lib/c.rb", line: 2 },
      { relativePath: A, line: 3 },
      { relativePath: "README", line: 1 },
    ]);

    const answer = await new ContainsDrill(qdrantHolding(rows), matcher).execute({ ...input, language: "ruby" }, ctx());

    expect(answer.rows.map((r) => r.id)).toEqual(["r1"]);
    expect(answer.contains).toEqual({
      totalHits: 2,
      totalMembers: 1,
      truncated: false,
      uncovered: [{ relativePath: "README", lines: [1] }],
    });
  });

  it("cuts bodies past the batch full-text budget to their first line and names them", async () => {
    const big = "x".repeat(BATCH_FULL_TEXT_CHAR_BUDGET - 10);
    const rows = [
      codeRow("a1", { relativePath: A, symbolId: "alpha", startLine: 1, endLine: 10, content: big }),
      codeRow("a2", {
        relativePath: A,
        symbolId: "beta",
        startLine: 12,
        endLine: 20,
        content: "function beta() {\n  return 1;\n}",
      }),
    ];
    const { matcher } = matcherAnswering([
      { relativePath: A, line: 3 },
      { relativePath: A, line: 13 },
    ]);

    const answer = await new ContainsDrill(qdrantHolding(rows), matcher).execute(input, ctx());

    expect(answer.rows[0].payload?.content).toBe(big);
    expect(answer.rows[1].payload?.content).toBe("function beta() {");
    expect(answer.budgetNotice).toContain("beta");
  });

  describe("collection route (bd tea-rags-mcp-vuv1h)", () => {
    const DOC = "docs/plan.md";
    const HITS: LiteralHit[] = [
      { relativePath: A, line: 3 },
      { relativePath: B, line: 7 },
      { relativePath: DOC, line: 2 },
    ];

    it("keeps only the hits the target collection's route admits — rows, totalHits and uncovered alike", async () => {
      const { matcher } = matcherAnswering(HITS);
      const collectionRoute = vi.fn((name: string) =>
        name === "code_x" ? (relativePath: string) => relativePath !== B && relativePath !== DOC : undefined,
      );

      const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher, collectionRoute).execute(input, ctx());

      expect(collectionRoute).toHaveBeenCalledWith("code_x", "/tree");
      expect(answer.rows.map((r) => r.id)).toEqual(["a1"]);
      expect(answer.contains).toEqual({ totalHits: 1, totalMembers: 1, truncated: false, uncovered: [] });
    });

    it("attributes an unindexed hit its route admits to that collection only", async () => {
      const { matcher } = matcherAnswering(HITS);
      const childRoute = (relativePath: string) => relativePath === DOC;

      const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher, () => childRoute).execute(input, ctx());

      expect(answer.rows).toEqual([]);
      expect(answer.contains).toEqual({
        totalHits: 1,
        totalMembers: 0,
        truncated: false,
        uncovered: [{ relativePath: DOC, lines: [2] }],
      });
    });

    it("keeps every hit when the collection has no route", async () => {
      const { matcher } = matcherAnswering(HITS);

      const answer = await new ContainsDrill(qdrantHolding(INDEX), matcher, () => undefined).execute(input, ctx());

      expect(answer.contains.totalHits).toBe(3);
      expect(answer.contains.uncovered).toEqual([{ relativePath: DOC, lines: [2] }]);
    });
  });
});
