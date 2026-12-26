---
when:
  - add a new MCP tool
  - expose an App method to agents as a tool
  - change what an existing MCP tool does or answers
  - errors from one tool reach the agent as raw stack traces
  - one tool's answer has no banner and looks unlike the other tools' answers
when_on_review:
  - the diff adds an MCP tool registration
  - the diff changes the body of a handler passed to a tool registration
what:
  Register through deps.register and answer with formatMcpResponse; the handler
  holds no try/catch and no logic
tags: [mcp_tool, error_handling]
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
