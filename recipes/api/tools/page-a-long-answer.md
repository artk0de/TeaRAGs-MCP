---
when:
  - return a list that can grow long from an MCP tool
  - an agent stops reading because the answer says it is complete
  - a tool answer is too large for the client
  - let the agent fetch a list of thousands of rows over several calls
  - asking for the next page returns nothing although rows were cut for size
when_on_review:
  - the diff adds an MCP tool whose answer holds a list of rows
  - the diff adds a list to the answer of an existing MCP tool or renames the
    path of one
  - the diff adds or changes limit, offset, truncated, nextOffset or a
    ResponseRowsPolicy of an MCP tool
what:
  Pass a ResponseRowsPolicy with offsetContinuation and offsetPageMarker to
  deps.register, never cut rows in the handler or set truncated from limit alone
tags: [mcp_tool, response_size]
paths:
  - "src/core/api/tools/**"
---

# Long answers

The register wrapper cuts an answer that exceeds the response budget after the
handler returned it. Tell it where the rows are and how to reach the rest:

```ts
const REVIEW_DOCS_ROWS: ResponseRowsPolicy = {
  rows: ["dirty.rows", "broken.rows", "unlinked.rows"],
  continuation: offsetContinuation(),
  pageMarker: offsetPageMarker(),
  narrowing: ["kinds", "pathPattern", "limit"],
};
```

This is `src/core/api/tools/doc-drift.ts`; the helpers are in
`response-budget.ts` beside it.

- `pageMarker` is needed when the answer carries its own paging fields. It
  rewrites `truncated` and `nextOffset` on the page that was cut.
- A tool without paging gives only `narrowing`: the parameters that make the
  answer smaller.
- Rows cut by the tool's own `limit` get the next call from
  `withPageContinuation`, as `get_callers` does.
- An expensive answer that must not be recomputed for each page carries its id:
  `offsetContinuation(["reportId"])`.

## Why

`review_docs` filled `truncated` from `limit`. The budget then removed more
rows, and the answer still said `truncated: false`. The agent treated a partial
list as the whole (bd tea-rags-mcp-e5eh5).

## Verify

Test with more rows than the budget holds: `truncated` is true, and reading from
`nextOffset` until the end gives every row once.
