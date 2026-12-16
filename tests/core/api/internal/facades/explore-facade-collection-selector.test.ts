/**
 * Until federated execution lands (bd tea-rags-mcp-a9b3 F4), the explore
 * facade refuses a collection list, `*` or a `group` with a typed error before
 * any pipeline work.
 */

import { describe, expect, it, vi } from "vitest";

import { ExploreFacade } from "../../../../../src/core/api/internal/facades/explore-facade.js";
import { CollectionListNotSupportedError } from "../../../../../src/core/api/public/errors.js";

function facadeWithUntouchedPipeline(): { facade: ExploreFacade; scroll: ReturnType<typeof vi.fn> } {
  const scroll = vi.fn();
  const facade = new ExploreFacade({
    qdrant: { scrollFiltered: scroll, collectionExists: scroll, search: scroll, hybridSearch: scroll } as any,
    embeddings: { embed: scroll } as any,
    reranker: {
      rerank: scroll,
      getDescriptors: vi.fn().mockReturnValue([]),
      getPresetNames: vi.fn().mockReturnValue([]),
    } as any,
    registry: { getAllFilters: vi.fn().mockReturnValue([]), getEssentialPayloadKeys: vi.fn() } as any,
    collectionRegistry: { findByName: scroll, findByPath: scroll, list: scroll, get: scroll },
  });
  return { facade, scroll };
}

describe("ExploreFacade — collection selector before federated execution", () => {
  it.each([
    ["a list", { project: "p", collection: ["main", "docs"] }],
    ["*", { project: "p", collection: "*" }],
    ["a group", { group: "stack" }],
  ])("semantic_search, hybrid_search and find_symbol refuse %s", async (_case, addressing) => {
    const { facade, scroll } = facadeWithUntouchedPipeline();
    await expect(facade.semanticSearch({ ...addressing, query: "q" })).rejects.toThrow(CollectionListNotSupportedError);
    await expect(facade.hybridSearch({ ...addressing, query: "q" })).rejects.toThrow(CollectionListNotSupportedError);
    await expect(facade.findSymbol({ ...addressing, symbol: "X" })).rejects.toThrow(/find_symbol reads one collection/);
    expect(scroll).not.toHaveBeenCalled();
  });
});
