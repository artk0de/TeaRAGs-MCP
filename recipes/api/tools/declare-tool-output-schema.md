---
when:
  - declare the output schema of a tool
  - a client rejects a tool answer that looks fine
  - change the fields a search result carries
  - describe the response shape of a tool so that clients can validate it
  - client says structured content does not match although all unit tests pass
when_on_review:
  - the diff adds or changes an outputSchema or a Zod schema in
    output-schemas.ts
  - the diff adds, removes or renames a field in the answer of a tool that
    declares an outputSchema
what:
  Mirror the contract type the tool returns and test the schema by parsing a
  real result, never a fixture written in the shape you expect
tags: [mcp_tool, tool_schema, testing]
paths:
  - "src/core/api/tools/**"
---

# The output schema of a tool

1. Take the DTO or contract type as the source (`RankingOverlaySchema` mirrors
   `RankingOverlay`).
2. Lists of records leave the tool as column tables, so declare both forms: a
   column table or an array of items. Produce them with `tabulateRecords` or
   `formatMcpResponse`; two rows is the threshold.
3. Use `.passthrough()` only for a bag whose keys depend on the run, such as the
   search `payload`. On a declared shape it hides a wrong declaration.
4. A path holds the same kind of value in every mode, `metaOnly` and `fields`
   included.

## Why

The search schema declared `relativePath`, `content` and `git` on each item. No
tool returned them. `.passthrough()` accepted the real answer, and the tests
parsed hand-written items in the imagined shape, so all was green (bd
tea-rags-mcp-nb32e, commit 23529cbfb).

## Verify

In `tests/core/api/tools/output-schemas.test.ts`, feed the schema what the
reranker or strategy returned. For a table, fold it back to records first
(`rowsOf` in `tests/helpers/column-table.ts`) and parse each with the strict
item schema.
