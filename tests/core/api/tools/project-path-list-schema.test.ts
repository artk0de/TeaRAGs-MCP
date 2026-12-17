/**
 * `project` / `path` lists on the MCP schemas (bd tea-rags-mcp-xjw2c): the
 * federated search tools take an alias list or a working-tree list (an ad-hoc
 * group); the single-collection tools keep one and say why a list is refused.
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

describe("project / path list schema", () => {
  it.each([
    ["semantic_search", schemas.SemanticSearchSchema, { query: "q" }],
    ["hybrid_search", schemas.HybridSearchSchema, { query: "q" }],
    ["find_symbol", schemas.FindSymbolSchema, { symbol: "X" }],
  ] as const)("%s accepts an alias list and a path list", (_tool, shape, base) => {
    expect(z.object(shape).parse({ ...base, project: ["a", "b"] }).project).toEqual(["a", "b"]);
    expect(z.object(shape).parse({ ...base, path: ["/x", "/y"] }).path).toEqual(["/x", "/y"]);
    expect(z.object(shape).parse({ ...base, project: "a" }).project).toBe("a");
    expect(z.object(shape).safeParse({ ...base, project: [] }).success).toBe(false);
    expect(z.object(shape).safeParse({ ...base, path: [] }).success).toBe(false);
    expect(z.object(shape).safeParse({ ...base, project: ["a", "Not An Alias!"] }).success).toBe(false);
  });

  it.each([
    ["rank_chunks", schemas.RankChunksSchema, { rerank: "techDebt" }],
    ["find_similar", schemas.FindSimilarSchema, { positiveIds: ["a"] }],
  ] as const)("%s rejects a project or path list with the limitation message", (_tool, shape, base) => {
    for (const listed of [{ project: ["a", "b"] }, { path: ["/x", "/y"] }]) {
      const result = z.object(shape).safeParse({ ...base, ...listed });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error?.issues)).toMatch(/federated search/);
    }
    expect(z.object(shape).parse({ ...base, project: "a" }).project).toBe("a");
  });

  it("the codegraph schema keeps project and path plain strings", () => {
    const shape = codegraphCollectionPathFields();
    expect(z.object(shape).safeParse({ project: ["a", "b"] }).success).toBe(false);
    expect(z.object(shape).safeParse({ path: ["/x", "/y"] }).success).toBe(false);
  });
});
