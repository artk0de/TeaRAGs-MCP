---
when:
  - add a parameter to a new or existing MCP tool
  - agents pass a filter and the answer ignores it
  - change the description, default or limit of a tool argument
  - let callers of semantic search narrow results by a new optional argument
  - results come back identical with or without an argument the tool promises
when_on_review:
  - the diff adds, renames or removes a field in the input schema of an MCP tool
  - the diff changes the description, default or limit of an MCP tool parameter
what:
  Expose only parameters the query path applies (typed filters come from
  SchemaBuilder#filterParamNames) and describe each in at most 20 words with
  limits interpolated from code constants
tags: [mcp_tool, tool_schema]
paths:
  - "src/core/api/tools/**"
---

# A parameter of an MCP tool

```ts
.describe(`Default 50; contains ${CONTAINS_DEFAULT_LIMIT}, max ${CONTAINS_MAX_LIMIT}.`),
```

- Applied: a typed filter field needs a filter descriptor in a registered
  trajectory. `schemas.ts` keeps only the fields named by
  `schemaBuilder.filterParamNames()`; do not list names by hand.
- Hint: at most 20 words with the one thing an agent would get wrong: unit,
  default, what it excludes. Longer reference text goes to
  `plugins/tea-rags/rules/guides/overview.md`.
- Numbers: interpolate the constant the handler uses. A typed-in default drifts.
- A meaning several tools share is one exported constant, such as
  `META_ONLY_CONTRACT`.

## Why

The agent trusts the schema and never reads the code. Eight graph filters were
listed while the graph was off, so searches ran unfiltered and looked filtered
(bd tea-rags-mcp-86wsz). A limit hint stated a default the handler did not use.

## Verify

- `npx vitest run tests/core/api/tools/param-applicability.test.ts`
- `npx tsx scripts/measure-tools-list.ts`: put the size before and after into
  the commit body.

Full rule: `.claude/rules/mcp-tool-schemas.md`.
