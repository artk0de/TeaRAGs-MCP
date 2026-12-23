/** Search queries take the query prefix; find_similar code and the model guard's canary stay on the document side. */
import { describe, expect, it, vi } from "vitest";

import { withTextPrefixes } from "../../../../../src/core/adapters/embeddings/prefixed-provider.js";
import { EmbeddingModelGuard } from "../../../../../src/core/adapters/qdrant/embedding-model-guard.js";
import { ExploreFacade } from "../../../../../src/core/api/internal/facades/explore-facade.js";
import { EMBEDDING_CANARY_TEXT } from "../../../../../src/core/contracts/constants.js";

const vector = { embedding: [1, 0], dimensions: 2 };

function makeFacade() {
  const embed = vi.fn(async (_text: string) => vector);
  const embedBatch = vi.fn(async (texts: string[]) => texts.map(() => vector));
  const provider = withTextPrefixes({ embed, embedBatch, getDimensions: () => 2, getModel: () => "m" } as any, {
    query: "query: ",
    document: "passage: ",
  });
  const facade = new ExploreFacade({
    qdrant: {
      collectionExists: vi.fn().mockResolvedValue(true),
      search: vi.fn().mockResolvedValue([]),
      queryGroups: vi.fn().mockResolvedValue([]),
      fusedSearch: vi.fn().mockResolvedValue([]),
      getCollectionInfo: vi.fn().mockResolvedValue({ hybridEnabled: false, pointsCount: 1 }),
      getPoint: vi.fn().mockResolvedValue(null),
    } as any,
    embeddings: provider,
    reranker: {
      hasCollectionStatsFor: vi.fn().mockReturnValue(false),
      setCollectionStats: vi.fn(),
      getCollectionStats: vi.fn().mockReturnValue(undefined),
      getPreset: vi.fn().mockReturnValue({ similarity: 1 }),
      getFullPreset: vi.fn().mockReturnValue({ signalLevel: undefined }),
      getDescriptors: vi.fn().mockReturnValue([]),
      rerank: vi.fn((results: unknown[]) => results),
    } as any,
    registry: {
      buildFilter: vi.fn().mockReturnValue(undefined),
      buildMergedFilter: vi.fn().mockReturnValue(undefined),
      getAllFilters: vi.fn().mockReturnValue([]),
    } as any,
    collectionRegistry: undefined as any,
    payloadSignals: [],
    essentialKeys: [],
  });
  return { facade, embed, embedBatch };
}

describe("ExploreOps query prefix", () => {
  it("prefixes a single query, every query variant and search_code", async () => {
    const { facade, embed, embedBatch } = makeFacade();

    await facade.semanticSearch({ collection: "c", query: "retry" });
    await facade.semanticSearch({ collection: "c", query: "retry ||| backoff" });
    await facade.searchCode({ collection: "c", query: "wait" });

    expect(embed.mock.calls.map(([text]) => text)).toEqual(["query: retry", "query: wait"]);
    expect(embedBatch.mock.calls.map(([texts]) => texts)).toEqual([["query: retry", "query: backoff"]]);
  });
});

describe("EmbeddingModelGuard under a document prefix", () => {
  const storedCanary = { text: EMBEDDING_CANARY_TEXT, vector: [1, 0] };
  const guardWith = (documentPrefix?: string) => {
    const provider = withTextPrefixes(
      {
        embed: async (text: string) => ({ embedding: text === EMBEDDING_CANARY_TEXT ? [1, 0] : [0, 1], dimensions: 2 }),
        getModel: () => "m",
      } as any,
      { query: "query: ", document: documentPrefix },
    );
    const qdrant = {
      getPoint: vi.fn().mockResolvedValue({ id: 1, payload: { embeddingModel: "m", canary: storedCanary } }),
      setPayload: vi.fn(),
    };
    return new EmbeddingModelGuard(qdrant as any, "m", 2, provider);
  };

  it("refuses an index built without the prefix and names the setting", async () => {
    await expect(guardWith("passage: ").ensureMatch("c")).rejects.toMatchObject({
      hint: expect.stringContaining("EMBEDDING_DOCUMENT_PREFIX"),
    });
  });

  it("accepts it when only a query prefix is configured", async () => {
    await expect(guardWith().ensureMatch("c")).resolves.toBeUndefined();
  });
});
