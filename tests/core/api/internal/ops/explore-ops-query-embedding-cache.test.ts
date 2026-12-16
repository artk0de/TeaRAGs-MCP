/**
 * ExploreOps — a federated call embeds its query once per embedding identity
 * (bd tea-rags-mcp-a9b3 F4). The vectors live in the request's
 * ExploreRequestScope, keyed by the binding's `identityKey` (else by its
 * provider): two collections embedded by one model share the vector, two
 * models each embed. Without a scope every call embeds, exactly as before.
 */

import { describe, expect, it, vi } from "vitest";

import type { CollectionEmbeddingsResolver } from "../../../../../src/core/api/internal/collection-embeddings.js";
import { ExploreOps } from "../../../../../src/core/api/internal/ops/explore-ops.js";
import { ExploreRequestScope } from "../../../../../src/core/domains/explore/request-scope.js";
import { productionFilterPreset } from "../../../../../src/core/domains/trajectory/static/filter-presets/production.js";

vi.mock("../../../../../src/core/domains/explore/post-process.js", () => ({
  computeFetchLimit: vi.fn((limit?: number) => ({
    requestedLimit: limit ?? 5,
    fetchLimit: (limit ?? 5) * 3,
  })),
  postProcess: vi.fn((results: any[]) => results),
  filterMetaOnly: vi.fn((results: any[]) =>
    results.map((r: any) => ({ score: r.score, relativePath: r.payload?.relativePath })),
  ),
}));

vi.mock("../../../../../src/core/adapters/qdrant/sparse.js", () => ({
  generateSparseVector: vi.fn(() => ({ indices: [1], values: [0.5] })),
  BM25SparseVectorGenerator: { generateSimple: vi.fn(() => ({ indices: [1], values: [0.5] })) },
}));

const HITS = [{ id: "1", score: 0.7, payload: { relativePath: "src/a.ts" } }];

function makeQdrant() {
  return {
    collectionExists: vi.fn().mockResolvedValue(true),
    scrollFiltered: vi.fn().mockResolvedValue(HITS),
    getPoint: vi.fn().mockResolvedValue(null),
    search: vi.fn().mockResolvedValue(HITS),
    queryGroups: vi.fn().mockResolvedValue([]),
    hybridSearch: vi.fn().mockResolvedValue(HITS),
    fusedSearch: vi.fn().mockResolvedValue(HITS),
    query: vi.fn().mockResolvedValue(HITS),
    scrollAll: vi.fn().mockResolvedValue([]),
    getCollectionInfo: vi.fn().mockResolvedValue({ hybridEnabled: true, pointsCount: 1 }),
    ensurePayloadIndex: vi.fn().mockResolvedValue(undefined),
  } as any;
}

function makeEmbeddings(vector: number[]) {
  return {
    embed: vi.fn().mockResolvedValue({ embedding: vector }),
    embedBatch: vi.fn(async (texts: string[]) => texts.map(() => ({ embedding: vector }))),
    getDimensions: vi.fn().mockReturnValue(vector.length),
    getModel: vi.fn().mockReturnValue("model"),
  } as any;
}

function makeGuard() {
  return { ensureMatch: vi.fn().mockResolvedValue(undefined) } as any;
}

function makeReranker(presetFilter?: unknown) {
  return {
    hasCollectionStats: false,
    hasCollectionStatsFor: vi.fn().mockReturnValue(false),
    setCollectionStats: vi.fn(),
    getPreset: vi.fn().mockReturnValue({ similarity: 1 }),
    getFullPreset: vi.fn().mockReturnValue(presetFilter ? { filter: presetFilter } : undefined),
    getCollectionStats: vi.fn().mockReturnValue(undefined),
    getDescriptors: vi.fn().mockReturnValue([]),
    rerank: vi.fn((results: any[]) => results),
  } as any;
}

function makeRegistry() {
  return {
    buildFilter: vi.fn().mockReturnValue(undefined),
    buildMergedFilter: vi.fn().mockImplementation((_typed: any, rawFilter?: any) => rawFilter),
    getAllFilters: vi.fn().mockReturnValue([]),
    getAllPayloadSignalDescriptors: vi.fn().mockReturnValue([]),
    getEssentialPayloadKeys: vi.fn().mockReturnValue([]),
    getFilterPresetDef: vi.fn((name: string) => (name === "production" ? productionFilterPreset : undefined)),
  } as any;
}

function makeCollectionRegistry() {
  return {
    findByName: vi.fn().mockReturnValue(null),
    findByPath: vi.fn().mockReturnValue(null),
    list: vi.fn().mockReturnValue([]),
  } as any;
}

type Binding = { embeddings: any; modelGuard: any; identityKey?: string };

function opsWith(bindings: Record<string, Binding>, presetFilter?: unknown) {
  const ambient = makeEmbeddings([1, 0, 0]);
  const resolver: CollectionEmbeddingsResolver = {
    forCollection: vi.fn(async (name: string) => bindings[name]),
  };
  return new ExploreOps({
    qdrant: makeQdrant(),
    embeddings: ambient,
    modelGuard: makeGuard(),
    collectionEmbeddings: resolver,
    reranker: makeReranker(presetFilter),
    registry: makeRegistry(),
    collectionRegistry: makeCollectionRegistry(),
    payloadSignals: [],
    essentialKeys: [],
  });
}

describe("ExploreOps — query embedding shared within one request scope", () => {
  it("two collections with one identityKey embed the query once", async () => {
    const a = makeEmbeddings([0.1, 0.2, 0.3]);
    const b = makeEmbeddings([0.1, 0.2, 0.3]);
    const ops = opsWith({
      code_a: { embeddings: a, modelGuard: makeGuard(), identityKey: "coderank" },
      code_b: { embeddings: b, modelGuard: makeGuard(), identityKey: "coderank" },
    });
    const scope = new ExploreRequestScope();

    await ops.semanticSearch({ collection: "code_a", query: "q" }, scope);
    await ops.semanticSearch({ collection: "code_b", query: "q" }, scope);
    expect(a.embed.mock.calls.length + b.embed.mock.calls.length).toBe(1);
  });

  it("two identities embed twice", async () => {
    const a = makeEmbeddings([0.1, 0.2, 0.3]);
    const b = makeEmbeddings([0.3, 0.2, 0.1]);
    const ops = opsWith({
      code_a: { embeddings: a, modelGuard: makeGuard(), identityKey: "coderank" },
      code_b: { embeddings: b, modelGuard: makeGuard(), identityKey: "jina" },
    });
    const scope = new ExploreRequestScope();

    await ops.hybridSearch({ collection: "code_a", query: "q" }, scope);
    await ops.hybridSearch({ collection: "code_b", query: "q" }, scope);
    expect(a.embed).toHaveBeenCalledTimes(1);
    expect(b.embed).toHaveBeenCalledTimes(1);
  });

  it("a binding without identityKey shares by its provider", async () => {
    const shared = makeEmbeddings([0.1, 0.2, 0.3]);
    const ops = opsWith({
      code_a: { embeddings: shared, modelGuard: makeGuard() },
      code_b: { embeddings: shared, modelGuard: makeGuard() },
    });
    const scope = new ExploreRequestScope();

    await ops.semanticSearch({ collection: "code_a", query: "q ||| r" }, scope);
    await ops.semanticSearch({ collection: "code_b", query: "q ||| r" }, scope);
    expect(shared.embedBatch).toHaveBeenCalledTimes(1);
  });

  it("without a scope every call embeds, as before", async () => {
    const shared = makeEmbeddings([0.1, 0.2, 0.3]);
    const ops = opsWith({
      code_a: { embeddings: shared, modelGuard: makeGuard(), identityKey: "coderank" },
      code_b: { embeddings: shared, modelGuard: makeGuard(), identityKey: "coderank" },
    });

    await ops.semanticSearch({ collection: "code_a", query: "q" });
    await ops.semanticSearch({ collection: "code_b", query: "q" });
    expect(shared.embed).toHaveBeenCalledTimes(2);
  });
});

describe("ExploreOps#impliesProductionFilter — what federated type pruning reads", () => {
  it("an explicit {presets} naming production implies it; any other explicit filter does not", () => {
    const ops = opsWith({});
    expect(ops.impliesProductionFilter({ filter: { presets: "coreLogic, production" } })).toBe(true);
    expect(ops.impliesProductionFilter({ filter: { presets: "coreLogic" } })).toBe(false);
    expect(ops.impliesProductionFilter({ filter: {} })).toBe(false);
  });

  it("no filter: the rerank preset's production default implies it unless the caller's scope drops it", () => {
    const ops = opsWith({}, { presets: "production" });
    expect(ops.impliesProductionFilter({ rerank: "techDebt" })).toBe(true);
    expect(ops.impliesProductionFilter({ rerank: "techDebt", testFile: "include" })).toBe(false);
    expect(ops.impliesProductionFilter({})).toBe(false);
  });
});
