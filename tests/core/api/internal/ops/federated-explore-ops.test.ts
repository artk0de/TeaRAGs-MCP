/**
 * FederatedExploreOps (bd tea-rags-mcp-a9b3 F4, spec §7) — one search over
 * several sub-collections / group members: type pruning, SERIAL per-target
 * runs (the Reranker's collection stats are one shared slot), per-target
 * degradation with the original error, RRF merge with provenance tags.
 */

import { describe, expect, it, vi } from "vitest";

import { EmbeddingModelMismatchError } from "../../../../../src/core/adapters/embeddings/errors.js";
import { FederatedExploreOps } from "../../../../../src/core/api/internal/ops/federated-explore-ops.js";
import type { ExploreResponse } from "../../../../../src/core/api/public/dto/index.js";
import type {
  FederatedSearchTarget,
  FederatedTargetDegradation,
} from "../../../../../src/core/contracts/types/federated-search.js";
import { CollectionNotFoundError } from "../../../../../src/core/domains/explore/index.js";

function target(collection: string, overrides: Partial<FederatedSearchTarget> = {}): FederatedSearchTarget {
  return {
    project: "pix",
    collection,
    collectionName: collection === "main" ? "code_pix" : `code_pix__${collection}`,
    path: "/repo/pix",
    type: collection === "main" ? "code" : "docs",
    explicit: true,
    ...overrides,
  };
}

function row(relativePath: string, startLine = 1, endLine = 10, score = 0.5) {
  return { id: `${relativePath}:${startLine}`, score, payload: { relativePath, startLine, endLine } };
}

type Answer = ExploreResponse | Error;

/** A fake ExploreOps answering per collectionName. */
function fakeExplore(answers: Record<string, Answer>, impliesProduction = false) {
  const answer = async (request: { collection?: string }): Promise<ExploreResponse> => {
    const found = answers[request.collection ?? ""];
    if (found === undefined) throw new Error(`no answer for ${request.collection}`);
    if (found instanceof Error) throw found;
    return found;
  };
  return {
    semanticSearch: vi.fn(answer),
    hybridSearch: vi.fn(answer),
    findSymbol: vi.fn(answer),
    impliesProductionFilter: vi.fn(() => impliesProduction),
  };
}

const NONE: FederatedTargetDegradation[] = [];

describe("FederatedExploreOps", () => {
  it("merges target lists by RRF and tags every row with its project and collections", async () => {
    const explore = fakeExplore({
      code_pix: { results: [row("src/a.ts"), row("src/b.ts")] },
      code_pix__docs: { results: [row("docs/x.md"), row("docs/y.md"), row("src/b.ts")] },
    });
    const ops = new FederatedExploreOps(explore);

    const response = await ops.semanticSearch(
      { project: "pix", query: "q", collection: ["main", "docs"] },
      { targets: [target("main"), target("docs")], degraded: NONE },
    );

    expect(response.results.map((r) => r.payload?.relativePath)).toEqual([
      "src/b.ts",
      "src/a.ts",
      "docs/x.md",
      "docs/y.md",
    ]);
    const [b, a] = response.results;
    expect(b.score).toBeCloseTo(1 / 62 + 1 / 63, 10);
    expect(b).toMatchObject({ project: "pix", collection: "main", collections: ["main", "docs"] });
    expect(a).toMatchObject({ project: "pix", collection: "main", collections: ["main"] });
    expect(a.score).toBeCloseTo(1 / 61, 10);
    expect(response.results[2]).toMatchObject({ collection: "docs", collections: ["docs"] });
  });

  it("runs the targets serially: the next target starts only after the previous one settled", async () => {
    let releaseFirst: () => void = () => undefined;
    const started: string[] = [];
    const explore = fakeExplore({});
    explore.semanticSearch.mockImplementation(async (request: { collection?: string }) => {
      started.push(request.collection ?? "");
      if (request.collection === "code_pix") {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return { results: [row(`${request.collection}.ts`)] };
    });
    const ops = new FederatedExploreOps(explore);

    const pending = ops.semanticSearch(
      { project: "pix", query: "q", collection: "*" },
      { targets: [target("main"), target("docs")], degraded: NONE },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started).toEqual(["code_pix"]);
    releaseFirst();
    await pending;
    expect(started).toEqual(["code_pix", "code_pix__docs"]);
  });

  it("addresses each target by its collectionName and the caller's checkout, never forwarding group", async () => {
    const explore = fakeExplore({ code_pix: { results: [] }, code_pix__docs: { results: [] } });
    const ops = new FederatedExploreOps(explore);

    await ops.hybridSearch(
      { path: "/repo/pix-wt", query: "q", collection: ["main", "docs"], limit: 3 },
      { targets: [target("main"), target("docs")], degraded: NONE },
    );
    expect(explore.hybridSearch.mock.calls.map(([request]) => request)).toEqual([
      { path: "/repo/pix-wt", query: "q", collection: "code_pix", limit: 3 },
      { path: "/repo/pix-wt", query: "q", collection: "code_pix__docs", limit: 3 },
    ]);

    explore.hybridSearch.mockClear();
    await ops.hybridSearch(
      { group: "stack", query: "q" },
      {
        targets: [target("main"), target("main", { project: "api", collectionName: "code_api", path: "/repo/api" })],
        degraded: NONE,
      },
    );
    expect(explore.hybridSearch.mock.calls.map(([request]) => request)).toEqual([
      { query: "q", collection: "code_pix", path: "/repo/pix" },
      { query: "q", collection: "code_api", path: "/repo/api" },
    ]);
  });

  it("shares one request scope between the targets of one call, a fresh one per call", async () => {
    const explore = fakeExplore({ code_pix: { results: [] }, code_pix__docs: { results: [] } });
    const ops = new FederatedExploreOps(explore);
    const federation = { targets: [target("main"), target("docs")], degraded: NONE };

    await ops.semanticSearch({ project: "pix", query: "q", collection: "*" }, federation);
    await ops.semanticSearch({ project: "pix", query: "q", collection: "*" }, federation);
    const scopes = explore.semanticSearch.mock.calls.map((call) => (call as unknown[])[1]);
    expect(scopes[0]).toBeDefined();
    expect(scopes[1]).toBe(scopes[0]);
    expect(scopes[2]).not.toBe(scopes[0]);
  });

  it("degrades a failing target with its ORIGINAL code and message; the others still answer", async () => {
    const mismatch = new EmbeddingModelMismatchError("jina", "coderank");
    const explore = fakeExplore({ code_pix: { results: [row("src/a.ts")] }, code_pix__docs: mismatch });
    const ops = new FederatedExploreOps(explore);

    const response = await ops.semanticSearch(
      { project: "pix", query: "q", collection: "*" },
      { targets: [target("main"), target("docs")], degraded: NONE },
    );
    expect(response.results).toHaveLength(1);
    expect(response.degraded).toEqual([
      { project: "pix", collection: "docs", error: { code: mismatch.code, message: mismatch.message } },
    ]);
  });

  it("carries the resolution's degraded members into the response", async () => {
    const explore = fakeExplore({ code_pix: { results: [row("src/a.ts")] } });
    const ops = new FederatedExploreOps(explore);
    const gone = { project: "old", collection: "main", error: { code: "PROJECT_NOT_REGISTERED", message: "gone" } };

    const response = await ops.semanticSearch(
      { group: "stack", query: "q" },
      { targets: [target("main")], degraded: [gone] },
    );
    expect(response.degraded).toEqual([gone]);
  });

  it("rethrows the first error when every target fails", async () => {
    const missing = new CollectionNotFoundError("code_pix");
    const explore = fakeExplore({ code_pix: missing, code_pix__docs: new Error("second") });
    const ops = new FederatedExploreOps(explore);

    await expect(
      ops.semanticSearch(
        { project: "pix", query: "q", collection: "*" },
        { targets: [target("main"), target("docs")], degraded: NONE },
      ),
    ).rejects.toBe(missing);
  });

  it("prunes reached-through-* targets by type and reports them in skipped; an explicit target is never pruned", async () => {
    const explore = fakeExplore(
      { code_pix: { results: [row("src/a.ts")] }, code_pix__docs: { results: [row("docs/x.md")] } },
      true,
    );
    const ops = new FederatedExploreOps(explore);

    const reached = await ops.semanticSearch(
      { project: "pix", query: "q", collection: "*", filter: { presets: "production" } },
      { targets: [target("main", { explicit: false }), target("docs", { explicit: false })], degraded: NONE },
    );
    expect(reached.skipped).toEqual([
      { project: "pix", collection: "docs", type: "docs", reason: "production filter" },
    ]);
    expect(explore.semanticSearch).toHaveBeenCalledTimes(1);

    const named = await ops.semanticSearch(
      { project: "pix", query: "q", collection: ["main", "docs"], filter: { presets: "production" } },
      { targets: [target("main"), target("docs")], degraded: NONE },
    );
    expect(named.skipped).toBeUndefined();
    expect(named.results).toHaveLength(2);
  });

  it("cuts the merged list to the request limit, 10 by default", async () => {
    const many = (prefix: string) => Array.from({ length: 8 }, (_, i) => row(`${prefix}/${i}.ts`));
    const explore = fakeExplore({ code_pix: { results: many("a") }, code_pix__docs: { results: many("b") } });
    const ops = new FederatedExploreOps(explore);
    const federation = { targets: [target("main"), target("docs")], degraded: NONE };

    expect(
      (await ops.semanticSearch({ project: "pix", query: "q", collection: "*" }, federation)).results,
    ).toHaveLength(10);
    expect(
      (await ops.semanticSearch({ project: "pix", query: "q", collection: "*", limit: 3 }, federation)).results,
    ).toHaveLength(3);
  });

  it("answers with the first target's workingTree and an empty explanation only when the merged list is empty", async () => {
    const tree = { tree: "/repo/pix" } as ExploreResponse["workingTree"];
    const empty = { reason: "noMatch", message: "nothing" } as ExploreResponse["empty"];
    const explore = fakeExplore({
      code_pix: { results: [], workingTree: tree, empty },
      code_pix__docs: {
        results: [row("docs/x.md")],
        workingTree: { tree: "/other" } as ExploreResponse["workingTree"],
      },
    });
    const ops = new FederatedExploreOps(explore);
    const federation = { targets: [target("main"), target("docs")], degraded: NONE };

    const answered = await ops.semanticSearch({ project: "pix", query: "q", collection: "*" }, federation);
    expect(answered.workingTree).toBe(tree);
    expect(answered.empty).toBeUndefined();

    const none = fakeExplore({
      code_pix: { results: [], workingTree: tree, empty },
      code_pix__docs: { results: [] },
    });
    const nothing = await new FederatedExploreOps(none).semanticSearch(
      { project: "pix", query: "q", collection: "*" },
      federation,
    );
    expect(nothing.results).toEqual([]);
    expect(nothing.empty).toBe(empty);
  });

  it("find_symbol merges unscored rows by position", async () => {
    const explore = fakeExplore({
      code_pix: { results: [{ id: "1", score: 1, payload: { relativePath: "src/a.ts", startLine: 1, endLine: 5 } }] },
      code_pix__docs: {
        results: [{ id: "2", score: 1, payload: { relativePath: "docs/a.md", startLine: 1, endLine: 5 } }],
      },
    });
    const ops = new FederatedExploreOps(explore);

    const response = await ops.findSymbol(
      { project: "pix", symbol: "A", collection: "*" },
      { targets: [target("main"), target("docs")], degraded: NONE },
    );
    expect(response.results.map((r) => r.collection)).toEqual(["main", "docs"]);
    expect(explore.findSymbol).toHaveBeenCalledTimes(2);
  });
});
