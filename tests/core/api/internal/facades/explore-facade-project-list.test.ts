/**
 * Ad-hoc groups through the explore facade (bd tea-rags-mcp-xjw2c): a `project`
 * list federates over the projects; a list of one is the scalar request, handed
 * to the single-collection pipeline with a scalar `project` / `path`.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { ExploreFacade } from "../../../../../src/core/api/internal/facades/explore-facade.js";
import { ExploreOps } from "../../../../../src/core/api/internal/ops/explore-ops.js";
import type { CollectionEntry, RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";

function entry(fields: Partial<CollectionEntry> & Pick<CollectionEntry, "collectionName" | "path">): CollectionEntry {
  return {
    name: null,
    embeddingModel: "m",
    embeddingDimensions: 8,
    qdrantUrl: "http://localhost:6333",
    indexedAt: "2026-12-17T00:00:00.000Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 1,
    ...fields,
  };
}

const ENTRIES = [
  entry({ name: "pix", collectionName: "code_pix", path: "/repo/pix" }),
  entry({ name: "api", collectionName: "code_api", path: "/repo/api" }),
];

const registry: RegistryLookup = {
  findByName: (name) => ENTRIES.find((e) => e.name === name) ?? null,
  findByPath: (path) => ENTRIES.find((e) => e.path === path) ?? null,
  list: () => ENTRIES,
  get: (collectionName) => ENTRIES.find((e) => e.collectionName === collectionName) ?? null,
};

function facade(): ExploreFacade {
  return new ExploreFacade({
    qdrant: {} as any,
    embeddings: {} as any,
    reranker: { getDescriptors: vi.fn().mockReturnValue([]), getPresetNames: vi.fn().mockReturnValue([]) } as any,
    registry: { getAllFilters: vi.fn().mockReturnValue([]), getEssentialPayloadKeys: vi.fn() } as any,
    collectionRegistry: registry,
  });
}

function answerPerCollection() {
  return async (request: { collection?: string }) => ({
    results: [{ id: request.collection ?? "", score: 1, payload: { relativePath: `${request.collection}.ts` } }],
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ExploreFacade — project list routing", () => {
  it("a project list federates over each project's main collection", async () => {
    const semantic = vi.spyOn(ExploreOps.prototype, "semanticSearch").mockImplementation(answerPerCollection());

    const response = await facade().semanticSearch({ project: ["pix", "api"], query: "q" });

    expect(semantic.mock.calls.map(([r]) => [r.collection, r.path, r.project])).toEqual([
      ["code_pix", "/repo/pix", undefined],
      ["code_api", "/repo/api", undefined],
    ]);
    expect(new Set(response.results.map((r) => r.project))).toEqual(new Set(["pix", "api"]));
  });

  it("a project list of one is the scalar request on the single-collection pipeline", async () => {
    const symbol = vi.spyOn(ExploreOps.prototype, "findSymbol").mockImplementation(answerPerCollection());

    await facade().findSymbol({ project: ["pix"], symbol: "X" });

    expect(symbol).toHaveBeenCalledTimes(1);
    expect(symbol.mock.calls[0]?.[0]).toEqual({ project: "pix", symbol: "X" });
  });

  it("a path list of one is the scalar request on the single-collection pipeline", async () => {
    const hybrid = vi.spyOn(ExploreOps.prototype, "hybridSearch").mockImplementation(answerPerCollection());

    await facade().hybridSearch({ path: ["/repo/api"], query: "q" });

    expect(hybrid.mock.calls[0]?.[0]).toEqual({ path: "/repo/api", query: "q" });
  });
});
