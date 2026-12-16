/**
 * Project groups — unregister_group tool registration (bd tea-rags-mcp-a9b3).
 *
 * Thin wrapper delegating to App.unregisterGroup. Idempotent: returns
 * { removed: false } when the group does not exist. Never touches projects.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { App } from "../public/index.js";
import { formatMcpResponse } from "./format.js";
import type { RegisterToolFn } from "./middleware/error-handler.js";

export const UnregisterGroupSchema = {
  name: z.string().min(1).describe("Group name to remove"),
};

export function registerUnregisterGroupTool(server: McpServer, deps: { app: App; register: RegisterToolFn }): void {
  const { app, register: registerToolSafe } = deps;

  registerToolSafe(
    server,
    "unregister_group",
    {
      title: "Unregister Group",
      description:
        "Remove a project group by name. Idempotent: removed=false if absent. Member projects stay registered.",
      inputSchema: UnregisterGroupSchema,
      annotations: { destructiveHint: true },
    },
    async ({ name }) => {
      const result = await app.unregisterGroup({ name });
      return formatMcpResponse(result);
    },
  );
}
