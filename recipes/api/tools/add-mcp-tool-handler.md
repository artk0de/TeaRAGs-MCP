---
when:
  - write the handler of a new MCP tool
  - expose an App method to agents as a tool
  - return data from a tool to the client
  - errors from one tool reach the agent as raw stack traces
  - one tool's answer has no banner and looks unlike the other tools' answers
what:
  Register through deps.register and answer with formatMcpResponse; the handler
  holds no try/catch and no logic
triggers:
  - "server.registerTool("
check: "formatMcpResponse("
tags: [mcp_tool, error_handling]
strength: must
paths:
  - "src/core/api/tools/**"
---

# MCP tool handler

```ts
deps.register(
  server,
  "find_recipe",
  { title, description, inputSchema },
  async (request: unknown) =>
    formatMcpResponse(await deps.app.findRecipe(request as FindRecipeRequest)),
);
```

- `deps.register` is `registerToolSafe` (`middleware/error-handler.ts`): it adds
  the error handling, the answer banner and the response budget.
- Never call `server.registerTool` directly and never catch in the handler.
- The logic belongs behind the `App` interface.

Example: `src/core/api/tools/find-recipe.ts`.
