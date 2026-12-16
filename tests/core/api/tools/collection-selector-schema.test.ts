/**
 * The `collection` selector on the MCP schemas (bd tea-rags-mcp-a9b3, spec §6):
 * the federated search tools take a name, a list or `*` plus `group`; the
 * single-collection tools keep one name and say why a list is refused.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { SchemaBuilder } from "../../../../src/core/api/index.js";
import { collectionPathFields as codegraphCollectionPathFields } from "../../../../src/core/api/tools/codegraph.js";
import { createSearchSchemas, TYPED_FILTER_PARAM_NAMES } from "../../../../src/core/api/tools/schemas.js";

const mockSchemaBuilder = {
  buildRerankSchema: () => z.string(),
  customWeightSignals: () => ["similarity"],
  buildFilterSchema: () => z.record(z.string(), z.any()),
  filterParamNames: () => [...TYPED_FILTER_PARAM_NAMES],
} as unknown as SchemaBuilder;

const schemas = createSearchSchemas(mockSchemaBuilder);

describe("collection selector schema", () => {
  it.each([
    ["semantic_search", schemas.SemanticSearchSchema, { query: "q" }],
    ["hybrid_search", schemas.HybridSearchSchema, { query: "q" }],
    ["find_symbol", schemas.FindSymbolSchema, { symbol: "X" }],
  ] as const)("%s accepts a collection list and a group", (_tool, shape, base) => {
    const parsed = z.object(shape).parse({ ...base, project: "p", collection: ["main", "docs"] });
    expect(parsed.collection).toEqual(["main", "docs"]);
    expect(z.object(shape).parse({ ...base, group: "stack" }).group).toBe("stack");
    expect(z.object(shape).safeParse({ ...base, collection: [] }).success).toBe(false);
  });

  it.each([
    ["rank_chunks", schemas.RankChunksSchema, { rerank: "techDebt" }],
    ["find_similar", schemas.FindSimilarSchema, { positiveIds: ["a"] }],
  ] as const)("%s rejects a collection list with the limitation message", (_tool, shape, base) => {
    const result = z.object(shape).safeParse({ ...base, project: "p", collection: ["main", "docs"] });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toMatch(/one collection/);
    expect(z.object(shape).parse({ ...base, collection: "docs" }).collection).toBe("docs");
    expect("group" in shape).toBe(false);
  });

  it("the codegraph schema keeps collection a plain string", () => {
    const shape = codegraphCollectionPathFields();
    expect(z.object(shape).safeParse({ collection: ["a", "b"] }).success).toBe(false);
    expect(z.object(shape).parse({ collection: "docs" }).collection).toBe("docs");
  });
});
