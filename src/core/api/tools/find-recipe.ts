/**
 * `find_recipe` MCP tool (bd tea-rags-mcp-hyp8y.1.8): the project's rule for a
 * task. When to call it is the plugin guidance's to say; the schema states the
 * contract only.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { App, FindRecipeRequest, McpAutoUpdateTrigger } from "../public/index.js";
import { appendAutoUpdateHint, formatMcpResponse, type McpToolResult } from "./format.js";
import type { RegisterToolFn } from "./middleware/error-handler.js";
import type { ResponseRowsPolicy } from "./response-budget.js";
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
    .describe(
      "What you will change in relativePath, not the whole task, in task words. Required unless tag; unused in review.",
    ),
  tag: z.string().optional().describe("List recipes with this tag, no embedding; with intent = search within it."),
  relativePath: z
    .union([z.string(), z.array(z.string()).min(1)])
    .optional()
    .describe(
      "File or directory you will change; pass whenever known: lists its rules. review: required, changed file or a list.",
    ),
  mode: z
    .enum(["create", "edit", "review"])
    .optional()
    .describe(
      "New file or existing; default: whether relativePath exists. Rules for the other kind are withheld. review = check a diff.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "Default 3; review: all. Omit with relativePath: an explicit limit leaves the component's own rules out.",
    ),
});

/** A review of a large change can list every recipe of the project; the lookup has no paging, a list of files splits. */
const FIND_RECIPE_ROWS: ResponseRowsPolicy = { rows: ["recipes"], narrowing: ["relativePath", "tag"] };

export function registerFindRecipeTool(
  server: McpServer,
  deps: { app: App; register: RegisterToolFn; autoUpdate?: McpAutoUpdateTrigger },
): void {
  deps.register(
    server,
    "find_recipe",
    {
      title: "Find Recipe",
      description:
        "Project rules for the change you are about to code, one call per folder. With relativePath: rules of that file, " +
        "nearest to the intent first, then those of the component itself. `when` decides: any one of its lines true of your change = the rule is obligatory, " +
        "even when the task does not mention its subject; a shared topic alone is not. Keep EVERY such rule, or none; " +
        "a line that hangs on a fact neither task nor code gives → ask the user before the edit. Read the kept rules in ONE " +
        "find_symbol(symbols: [<paths>]). match: confident = the first most likely governs, its body is included; " +
        "possible = choose; none = no rule (reason). None kept → code as usual, no second call by tag or other words. " +
        "mode review: rules to check in the diff of the given files; whenOnReview decides, the file holds the rule; withoutReviewCondition = covering rules not listed.",
      inputSchema: FindRecipeInputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
      responseRows: FIND_RECIPE_ROWS,
    },
    async (request: unknown): Promise<McpToolResult> => {
      const search = request as FindRecipeRequest;
      const answer = await deps.app.findRecipe(search);
      return appendAutoUpdateHint(formatMcpResponse(answer), deps.autoUpdate?.hintFor(search) ?? null);
    },
  );
}
