/**
 * Federated execution (bd tea-rags-mcp-a9b3 F4): the explore facade resolves a
 * search request's targets — a single collection keeps the single-collection
 * pipeline; a collection list, `*` or a `group` runs every target and merges.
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
  entry({ collectionName: "code_pix__docs", path: "/repo/pix", parent: "code_pix", childName: "docs" }),
  entry({ name: "api", collectionName: "code_api", path: "/repo/api" }),
];

const registry: RegistryLookup = {
  findByName: (name) => ENTRIES.find((e) => e.name === name) ?? null,
  findByPath: (path) => ENTRIES.find((e) => e.path === path && e.parent === undefined) ?? null,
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
    projectGroups: { groupMembers: (name) => (name === "stack" ? ["pix", "api"] : null), groupNames: () => ["stack"] },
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

describe("ExploreFacade — collection selector routing", () => {
  it("a single sub-collection name keeps the single-collection pipeline, unchanged", async () => {
    const semantic = vi.spyOn(ExploreOps.prototype, "semanticSearch").mockImplementation(answerPerCollection());
    const response = await facade().semanticSearch({ project: "pix", collection: "docs", query: "q" });
    expect(semantic).toHaveBeenCalledTimes(1);
    expect(semantic.mock.calls[0]?.[0]).toEqual({ project: "pix", collection: "docs", query: "q" });
    expect(response.results[0]).not.toHaveProperty("collections");
  });

  it.each([
    ["a list", { project: "pix", collection: ["main", "docs"] }],
    ["*", { project: "pix", collection: "*" }],
  ])("semantic_search and hybrid_search federate %s over the project's collections", async (_case, addressing) => {
    const semantic = vi.spyOn(ExploreOps.prototype, "semanticSearch").mockImplementation(answerPerCollection());
    const hybrid = vi.spyOn(ExploreOps.prototype, "hybridSearch").mockImplementation(answerPerCollection());
    const request = { ...addressing, query: "q" };

    const semanticAnswer = await facade().semanticSearch(request);
    await facade().hybridSearch(request);
    expect(semantic.mock.calls.map(([r]) => r.collection)).toEqual(["code_pix", "code_pix__docs"]);
    expect(hybrid.mock.calls.map(([r]) => r.collection)).toEqual(["code_pix", "code_pix__docs"]);
    expect(semanticAnswer.results.map((r) => r.collection)).toEqual(["main", "docs"]);
  });

  it("find_symbol federates a group over its members' main collections", async () => {
    const findSymbol = vi.spyOn(ExploreOps.prototype, "findSymbol").mockImplementation(answerPerCollection());
    const response = await facade().findSymbol({ group: "stack", symbol: "X" });
    expect(findSymbol.mock.calls.map(([r]) => r.collection)).toEqual(["code_pix", "code_api"]);
    expect(response.results.map((r) => r.project)).toEqual(["pix", "api"]);
  });

  it("find_symbol validation still runs before a federated call", async () => {
    const findSymbol = vi.spyOn(ExploreOps.prototype, "findSymbol").mockImplementation(answerPerCollection());
    await expect(facade().findSymbol({ group: "stack" })).rejects.toThrow(/either symbol or relativePath/);
    expect(findSymbol).not.toHaveBeenCalled();
  });
});
