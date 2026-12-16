/**
 * Project groups — register_group tool registration (bd tea-rags-mcp-a9b3).
 *
 * Thin wrapper delegating to App.registerGroup: a named set of registered
 * project aliases, persisted in ~/.tea-rags/registry.json.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { PROJECT_NAME_RE, type App } from "../public/index.js";
import { formatMcpResponse } from "./format.js";
import type { RegisterToolFn } from "./middleware/error-handler.js";

export const RegisterGroupSchema = {
  name: z
    .string()
    .regex(PROJECT_NAME_RE, `Group name must match ${PROJECT_NAME_RE.source}`)
    .describe("Group name (lowercase, digits, '-', '_'; max 64 chars)"),
  projects: z.array(z.string().min(1)).min(1).describe("Member project aliases; each must be registered"),
};

export function registerRegisterGroupTool(server: McpServer, deps: { app: App; register: RegisterToolFn }): void {
  const { app, register: registerToolSafe } = deps;

  registerToolSafe(
    server,
    "register_group",
    {
      title: "Register Group",
      description: "Create or overwrite a named group of registered project aliases; an unknown alias is an error.",
      inputSchema: RegisterGroupSchema,
      annotations: { idempotentHint: true },
    },
    async ({ name, projects }) => {
      const result = await app.registerGroup({ name, projects });
      return formatMcpResponse(result);
    },
  );
}
