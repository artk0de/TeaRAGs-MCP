/**
 * `find_recipe` MCP tool (bd tea-rags-mcp-hyp8y.1.8): the project's rule for a
 * task. When to call it is the plugin guidance's to say; the schema states the
 * contract only.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { App, FindRecipeRequest } from "../public/index.js";
import { formatMcpResponse, type McpToolResult } from "./format.js";
import type { RegisterToolFn } from "./middleware/error-handler.js";
import { singleCollectionPathFields } from "./schemas.js";

const FindRecipeInputSchema = z.object({
  ...singleCollectionPathFields(),
  collection: z
    .union([z.string(), z.array(z.string()).min(1)])
    .optional()
    .describe("Recipes collection name or list; default every recipes collection."),
  intent: z
    .string()
    .optional()
    .describe("What you will change in relativePath, not the whole task, in task words. Required unless tag."),
  tag: z.string().optional().describe("List recipes with this tag, no embedding; with intent = search within it."),
  relativePath: z
    .string()
    .optional()
    .describe("File or directory you will change; pass it whenever known: lists the rules covering it."),
  mode: z
    .enum(["create", "edit"])
    .optional()
    .describe("New file or existing one; default: whether relativePath exists. Rules for the other kind are withheld."),
  limit: z.number().int().min(1).optional().describe("Default 3; 10 with intent + relativePath."),
});

export function registerFindRecipeTool(server: McpServer, deps: { app: App; register: RegisterToolFn }): void {
  deps.register(
    server,
    "find_recipe",
    {
      title: "Find Recipe",
      description:
        "Project rule for the change you are about to code, one call per folder. With relativePath: up to 10 rules of that file, best first; " +
        "keep the ONE whose situation really arises in your task (a shared topic is not enough) or none, " +
        "read it with find_symbol(relativePath). match: confident = the first most likely governs, its body is included; " +
        "possible = choose; none = no rule (reason), code as usual.",
      inputSchema: FindRecipeInputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (request: unknown): Promise<McpToolResult> =>
      formatMcpResponse(await deps.app.findRecipe(request as FindRecipeRequest)),
  );
}
