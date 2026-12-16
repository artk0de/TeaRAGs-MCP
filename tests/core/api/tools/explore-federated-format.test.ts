/**
 * A federated answer (bd tea-rags-mcp-a9b3 F4) reaches the MCP output whole:
 * `skipped` / `degraded` as top-level keys, and each row's provenance
 * (`project`, `collection`, `collections`) as columns of the result table.
 */

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { App, SchemaBuilder } from "../../../../src/core/api/index.js";
import type { ExploreResponse } from "../../../../src/core/api/public/dto/explore.js";
import { registerSearchTools } from "../../../../src/core/api/tools/explore.js";
import { FindSymbolOutputSchema, SearchResultOutputSchema } from "../../../../src/core/api/tools/output-schemas.js";
import { TYPED_FILTER_PARAM_NAMES } from "../../../../src/core/api/tools/schemas.js";
import { recordsOf } from "../../../helpers/column-table.js";

type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<unknown>;

function handlersFor(response: ExploreResponse): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  const register = vi.fn((_server: unknown, name: string, _config: unknown, handler: unknown) => {
    handlers.set(name, handler as Handler);
  });
  const app = {
    semanticSearch: vi.fn().mockResolvedValue(response),
    hybridSearch: vi.fn().mockResolvedValue(response),
    rankChunks: vi.fn().mockResolvedValue(response),
    findSimilar: vi.fn().mockResolvedValue(response),
    findSymbol: vi.fn().mockResolvedValue(response),
  } as unknown as App;
  const schemaBuilder = {
    buildRerankSchema: vi.fn(() => z.any()),
    customWeightSignals: () => ["similarity"],
    buildFilterSchema: vi.fn(() => z.any()),
    filterParamNames: vi.fn(() => [...TYPED_FILTER_PARAM_NAMES]),
  } as unknown as SchemaBuilder;
  registerSearchTools({} as Parameters<typeof registerSearchTools>[0], { app, schemaBuilder, register });
  return handlers;
}

const FEDERATED: ExploreResponse = {
  results: [
    {
      id: "1",
      score: 0.03,
      payload: { relativePath: "src/a.ts", startLine: 1, endLine: 9 },
      project: "pix",
      collection: "main",
      collections: ["main", "docs"],
    },
    {
      id: "2",
      score: 0.01,
      payload: { relativePath: "docs/x.md", startLine: 1, endLine: 4 },
      project: "pix",
      collection: "docs",
      collections: ["docs"],
    },
  ],
  skipped: [{ project: "pix", collection: "tests", type: "tests", reason: "production filter" }],
  degraded: [{ project: "api", collection: "main", error: { code: "EXPLORE_COLLECTION_NOT_FOUND", message: "gone" } }],
};

describe("search tools — federated answer", () => {
  it.each(["semantic_search", "hybrid_search", "find_symbol"])(
    "%s emits skipped, degraded and each row's provenance",
    async (name) => {
      const handler = handlersFor(FEDERATED).get(name)!;
      const args = name === "find_symbol" ? { project: "pix", symbol: "A" } : { project: "pix", query: "q" };
      const result = (await handler(args, {})) as { structuredContent: Record<string, any> };
      const out = result.structuredContent;

      expect(out.skipped).toEqual(FEDERATED.skipped);
      expect(out.degraded).toEqual(FEDERATED.degraded);
      const rows = recordsOf(out.results);
      expect(rows.map((r) => [r.project, r.collection, r.collections])).toEqual([
        ["pix", "main", ["main", "docs"]],
        ["pix", "docs", ["docs"]],
      ]);
      const schema = z.object(name === "find_symbol" ? FindSymbolOutputSchema : SearchResultOutputSchema);
      const parsed = schema.parse(out) as Record<string, unknown>;
      expect(parsed.skipped).toEqual(FEDERATED.skipped);
      expect(parsed.degraded).toEqual(FEDERATED.degraded);
    },
  );
});
