/**
 * A `find_symbol contains:` over a project family reads its targets in
 * parallel and shares one request scope (bd tea-rags-mcp-zfchm): run one after
 * the other, each target paid its own tree measurement and literal match, and
 * a 4-child family cost ~1.3 s over a main-only read. A directory main owns is
 * read once — its owner probe is main's answer in the family listing.
 */

import { describe, expect, it, vi } from "vitest";

import { FederatedExploreOps } from "../../../../../src/core/api/internal/ops/federated-explore-ops.js";
import type { ExploreResponse } from "../../../../../src/core/api/public/dto/index.js";
import type { FederatedSearchTarget } from "../../../../../src/core/contracts/types/federated-search.js";
import { ExploreRequestScope } from "../../../../../src/core/domains/explore/index.js";

function target(collection: string): FederatedSearchTarget {
  return {
    project: "pix",
    collection,
    collectionName: collection === "main" ? "code_pix" : `code_pix__${collection}`,
    path: "/repo/pix",
    type: collection === "main" ? "code" : "docs",
    explicit: false,
  };
}

const FAMILY = [target("main"), target("docs"), target("notes")];

function row(relativePath: string) {
  return { id: relativePath, score: 1, payload: { relativePath, startLine: 1, endLine: 3 } };
}

interface Deferred {
  collection: string;
  scope: unknown;
  resolve: (response: ExploreResponse) => void;
}

/** A pipeline whose find_symbol answers only when the test resolves it. */
function deferredExplore() {
  const started: Deferred[] = [];
  const findSymbol = vi.fn(
    async (request: { collection?: string }, scope?: unknown) =>
      new Promise<ExploreResponse>((resolve) => {
        started.push({ collection: request.collection ?? "", scope, resolve });
      }),
  );
  return {
    started,
    explore: {
      semanticSearch: vi.fn(),
      hybridSearch: vi.fn(),
      findSymbol,
      impliesProductionFilter: vi.fn(() => false),
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function containsAnswer(relativePath: string): ExploreResponse {
  return {
    results: [row(relativePath)],
    contains: { totalHits: 1, totalMembers: 1, truncated: false, uncovered: [] },
  };
}

describe("FederatedExploreOps — parallel contains fan-out", () => {
  it("starts every target's contains read before any answers, and merges in family order", async () => {
    const { started, explore } = deferredExplore();
    const ops = new FederatedExploreOps(explore);

    const pending = ops.findSymbol({ project: "pix", contains: ["needle"] }, { targets: FAMILY, degraded: [] });
    await settle();

    expect(started.map((call) => call.collection)).toEqual(["code_pix", "code_pix__docs", "code_pix__notes"]);
    // Answer in reverse: the merge still follows the family order.
    for (const call of [...started].reverse()) call.resolve(containsAnswer(`${call.collection}.md`));
    const response = await pending;

    expect(response.results.map((r) => r.payload?.relativePath)).toEqual([
      "code_pix.md",
      "code_pix__docs.md",
      "code_pix__notes.md",
    ]);
    expect(response.contains?.totalHits).toBe(3);
  });

  it("hands every target the same request scope", async () => {
    const { started, explore } = deferredExplore();
    const ops = new FederatedExploreOps(explore);

    const pending = ops.findSymbol({ project: "pix", contains: "needle" }, { targets: FAMILY, degraded: [] });
    await settle();
    for (const call of started) call.resolve(containsAnswer(`${call.collection}.md`));
    await pending;

    expect(started[0].scope).toBeInstanceOf(ExploreRequestScope);
    expect(new Set(started.map((call) => call.scope)).size).toBe(1);
  });

  it("a failing target degrades while the parallel others still answer", async () => {
    const { started, explore } = deferredExplore();
    const ops = new FederatedExploreOps(explore);
    explore.findSymbol.mockImplementationOnce(async () => {
      throw new Error("main down");
    });

    const pending = ops.findSymbol({ project: "pix", contains: "needle" }, { targets: FAMILY, degraded: [] });
    await settle();
    expect(started.map((call) => call.collection)).toEqual(["code_pix__docs", "code_pix__notes"]);
    for (const call of started) call.resolve(containsAnswer(`${call.collection}.md`));
    const response = await pending;

    expect(response.results.map((r) => r.payload?.relativePath)).toEqual(["code_pix__docs.md", "code_pix__notes.md"]);
    expect(response.degraded).toEqual([expect.objectContaining({ collection: "main" })]);
  });

  it("a symbol lookup across the family stays one target at a time (shared Reranker stats slot)", async () => {
    const { started, explore } = deferredExplore();
    const ops = new FederatedExploreOps(explore);

    const pending = ops.findSymbol({ project: "pix", symbol: "Foo" }, { targets: FAMILY, degraded: [] });
    await settle();
    expect(started).toHaveLength(1);

    for (let i = 0; i < FAMILY.length; i++) {
      started[i].resolve({ results: [] });
      await settle();
    }
    await pending;
    expect(started).toHaveLength(3);
  });
});

describe("FederatedExploreOps — a directory main owns", () => {
  it("is read from main once: the owner probe is main's answer in the family listing", async () => {
    const reads: string[] = [];
    const explore = {
      semanticSearch: vi.fn(),
      hybridSearch: vi.fn(),
      impliesProductionFilter: vi.fn(() => false),
      findSymbol: vi.fn(async (request: { collection?: string }): Promise<ExploreResponse> => {
        const collection = request.collection ?? "code_pix";
        reads.push(collection);
        return {
          results: [row(`${collection}/a.ts`)],
          directory: { kind: "directory", dir: "src", subdirs: [], total: 1, truncated: false },
        };
      }),
    };
    // Every child owns markdown only: `src` belongs to main.
    const route = (collectionName: string) =>
      collectionName === "code_pix" ? undefined : (relativePath: string) => relativePath.endsWith(".md");
    const ops = new FederatedExploreOps(explore, route);

    const response = await ops.findSymbolAtAddress({ project: "pix", relativePath: "src" }, FAMILY, {
      project: "pix",
      relativePath: "src",
    });

    expect(reads.filter((collection) => collection === "code_pix")).toHaveLength(1);
    expect(reads).toHaveLength(3);
    expect(response.results.map((r) => r.payload?.relativePath)).toEqual([
      "code_pix/a.ts",
      "code_pix__docs/a.ts",
      "code_pix__notes/a.ts",
    ]);
  });
});
