/** `find_recipe` MCP tool (bd tea-rags-mcp-hyp8y.1.8): schema contract, forwarding, registration with the full set. */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";

import { createApp, type App, type AppDeps } from "../../../../src/core/api/index.js";
import { registerFindRecipeTool } from "../../../../src/core/api/tools/find-recipe.js";
import { formatMcpResponse } from "../../../../src/core/api/tools/format.js";
import { enforceResponseBudget, type ResponseRowsPolicy } from "../../../../src/core/api/tools/response-budget.js";

interface RegisteredTool {
  config: {
    inputSchema: { safeParse: (input: unknown) => { success: boolean; data?: unknown } };
    annotations: Record<string, boolean>;
  };
  handler: (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
}

function registerTool(findRecipe = vi.fn()): RegisteredTool {
  const register = vi.fn();
  registerFindRecipeTool({} as McpServer, { app: { findRecipe } as unknown as App, register });
  const [, name, config, handler] = register.mock.calls[0];
  expect(name).toBe("find_recipe");
  return { config, handler };
}

describe("find_recipe tool", () => {
  it("checks auto-update on recipe reads and preserves the JSON answer", async () => {
    const register = vi.fn();
    const result = { match: "none", recipes: [], reason: "belowThreshold" };
    const app = { findRecipe: vi.fn().mockResolvedValue(result) } as unknown as App;
    const hintFor = vi.fn().mockReturnValue("index updating in background");
    registerFindRecipeTool({} as McpServer, { app, register, autoUpdate: { hintFor } });
    const request = { project: "p", collection: ["recipes"], tag: "service" };
    const response = await register.mock.calls[0][3](request);
    expect(hintFor).toHaveBeenCalledWith(expect.objectContaining({ project: "p", collection: ["recipes"] }));
    expect(JSON.parse(response.content[0].text)).toEqual(result);
    expect(response.content[1].text).toBe("index updating in background");
  });

  it("is read-only and takes one project, a collection name or a list", () => {
    const { config } = registerTool();
    expect(config.annotations).toMatchObject({ readOnlyHint: true });
    expect(config.inputSchema.safeParse({ project: "p", intent: "x", collection: ["a", "b"] }).success).toBe(true);
    expect(config.inputSchema.safeParse({ project: "p", tag: "x", collection: "a", limit: 5 }).data).toMatchObject({
      limit: 5,
    });
    expect(config.inputSchema.safeParse({ project: ["p", "q"], intent: "x" }).success).toBe(false);
    expect(config.inputSchema.safeParse({ project: "p", intent: "x", limit: 0 }).success).toBe(false);
  });

  it("takes create or edit as mode", () => {
    const { inputSchema } = registerTool().config;
    expect(inputSchema.safeParse({ project: "p", intent: "x", mode: "create" }).data).toMatchObject({ mode: "create" });
    expect(inputSchema.safeParse({ project: "p", intent: "x", mode: "all" }).success).toBe(false);
  });

  it("takes review as mode, with one path or a list of them", () => {
    const { inputSchema } = registerTool().config;
    for (const relativePath of ["src/a.ts", ["src/a.ts", "src/b.ts"]]) {
      const request = { project: "p", mode: "review", relativePath };
      expect(inputSchema.safeParse(request).data).toEqual(request);
    }
    expect(inputSchema.safeParse({ project: "p", mode: "review", relativePath: [] }).success).toBe(false);
  });

  it("cuts a review list that outgrows the response budget, and says so with the way to split it", () => {
    const { responseRows } = registerTool().config as { responseRows?: ResponseRowsPolicy };
    const recipes = Array.from({ length: 400 }, (_, i) => ({
      relativePath: `r/${i}.md`,
      whenOnReview: ["x".repeat(200)],
    }));
    const cut = enforceResponseBudget(
      formatMcpResponse({ match: "possible", recipes }),
      "find_recipe",
      {},
      responseRows!,
    );
    const { truncated } = JSON.parse(cut.content[0].text ?? "");
    expect(truncated.returned + truncated.omitted).toBe(400);
    expect(truncated.message).toContain("relativePath");
  });

  it("forwards the request and answers the result as JSON", async () => {
    const result = { match: "none", recipes: [], reason: "noRecipeCollections" };
    const findRecipe = vi.fn().mockResolvedValue(result);
    const response = await registerTool(findRecipe).handler({ project: "p", intent: "x" });
    expect(findRecipe).toHaveBeenCalledWith({ project: "p", intent: "x" });
    expect(JSON.parse(response.content[0].text)).toEqual(result);
  });
});

describe("App.findRecipe", () => {
  it("delegates to the recipe ops", async () => {
    const findRecipe = vi.fn().mockResolvedValue({ match: "none", recipes: [] });
    const app = createApp({
      collectionOps: {},
      documentOps: {},
      recipeOps: { findRecipe },
    } as unknown as AppDeps);
    await app.findRecipe({ project: "p", intent: "x" });
    expect(findRecipe).toHaveBeenCalledWith({ project: "p", intent: "x" });
  });
});
