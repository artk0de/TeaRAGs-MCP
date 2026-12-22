/** The recipe tag line on the wire (bd tea-rags-mcp-hyp8y.1.9): find_symbol's envelope, schema and response budget. */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { App, SchemaBuilder } from "../../../../src/core/api/index.js";
import type { ExploreResponse } from "../../../../src/core/api/public/dto/explore.js";
import { registerSearchTools } from "../../../../src/core/api/tools/explore.js";
import type { McpToolResult } from "../../../../src/core/api/tools/format.js";
import { createRegisterTool } from "../../../../src/core/api/tools/middleware/error-handler.js";
import { FindSymbolOutputSchema, SearchResultOutputSchema } from "../../../../src/core/api/tools/output-schemas.js";
import { RESPONSE_BUDGET_CHARS } from "../../../../src/core/api/tools/response-budget.js";
import { TYPED_FILTER_PARAM_NAMES } from "../../../../src/core/api/tools/schemas.js";

const RECIPES = { tags: ["retry", "timeout"], tool: "find_recipe" as const };

/** find_symbol's answer as a client receives it, through the real registration middleware. */
async function answerOf(response: ExploreResponse): Promise<Record<string, any>> {
  const handlers = new Map<string, (args: unknown, extra: unknown) => Promise<McpToolResult>>();
  const server = {
    registerTool: (name: string, _config: unknown, handler: never) => handlers.set(name, handler),
  } as unknown as McpServer;
  const schemaBuilder = {
    buildRerankSchema: () => z.any(),
    customWeightSignals: () => ["similarity"],
    buildFilterSchema: () => z.any(),
    filterParamNames: () => [...TYPED_FILTER_PARAM_NAMES],
  } as unknown as SchemaBuilder;
  const app = { findSymbol: vi.fn().mockResolvedValue(response) } as unknown as App;
  registerSearchTools(server, { app, schemaBuilder, register: createRegisterTool() });
  const result = await handlers.get("find_symbol")!({ project: "pix", symbol: "A" }, {});
  return result.structuredContent as Record<string, any>;
}

const rows = (count: number, chars: number): ExploreResponse["results"] =>
  Array.from({ length: count }, (_, i) => ({
    id: String(i),
    score: 1,
    payload: { relativePath: `src/${String(i)}.ts`, content: "x".repeat(chars) },
  }));

describe("find_symbol recipe tag line output", () => {
  it("adds the one field and leaves every other as it was, banner included", async () => {
    const response: ExploreResponse = { results: rows(2, 10), batchNotice: "n" };

    const { recipes, ...rest } = await answerOf({ ...response, recipes: RECIPES });

    expect(recipes).toEqual(RECIPES);
    expect(rest).toEqual(await answerOf(response));
    expect(await answerOf(response)).not.toHaveProperty("recipes");
  });

  it("is declared on find_symbol's output schema alone", () => {
    expect(z.object(FindSymbolOutputSchema).strict().parse({ results: [], recipes: RECIPES }).recipes).toEqual(RECIPES);
    expect(SearchResultOutputSchema).not.toHaveProperty("recipes");
  });

  it("costs an answer at the edge of the response budget no row", async () => {
    const baseline = JSON.stringify(await answerOf({ results: rows(2, 1) })).length;
    const results = rows(2, Math.floor((RESPONSE_BUDGET_CHARS - baseline) / 2));

    const plain = await answerOf({ results });
    const tagged = await answerOf({ results, recipes: RECIPES });

    expect(plain).not.toHaveProperty("truncated");
    expect(tagged).toEqual({ ...plain, recipes: RECIPES });
  });

  it("keeps the line and the same rows when the answer is cut anyway", async () => {
    const results = rows(30, 2_000);
    const plain = await answerOf({ results });

    expect(plain.truncated.omitted).toBeGreaterThan(0);
    expect(await answerOf({ results, recipes: RECIPES })).toEqual({ ...plain, recipes: RECIPES });
  });
});
