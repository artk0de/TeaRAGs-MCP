---
when:
  - add a graph table that stores a file path or a method
  - callers or callees list a method that was deleted weeks ago
  - code is renamed or starts to be ignored and its old data remains
  - store per-symbol or per-file facts in a new graph database table
  - a file from which every call was removed still lists its old calls
when_on_review:
  - the diff adds a cg_* table
  - the diff adds a path or symbol id column to an existing cg_* table
  - the diff adds a new source of rows to an existing cg_* table
  - the diff changes what happens to graph rows of a deleted or excluded file
  - the diff changes which walked files are passed to a write of a cg_* table
what:
  Give a new cg_* table a delete path for each way its source can vanish -
  symbol removed, file removed, file newly excluded - and pass an empty list for
  a file that declares nothing
tags: [call_graph, duckdb, incremental]
paths:
  - "src/core/domains/trajectory/codegraph/**"
  - "src/core/adapters/duckdb/**"
---

# No graph row outlives its source

An incremental run does not visit unchanged files, so a stale row stays until a
full rebuild.

| What vanished                      | Who removes the rows                                          |
| ---------------------------------- | ------------------------------------------------------------- |
| Something in a file still present  | the per-file diff when the file is walked again               |
| A symbol that others still call    | the symbol upsert, which also drops edges INTO the symbol     |
| A file deleted, renamed or ignored | `handleDeletedPaths`, then `DuckDbFileGraphStore#removeFiles` |
| A file excluded from the graph     | the repair pass of the enrichment coordinator                 |

1. Name the path column `rel_path` or `<role>_rel_path`. The test matrix finds
   every such column by itself and fails when a deleted file leaves a row.
2. Add the table to the `REMOVED_FILE_*_TABLES` list that fits its path columns.
   `removeFile` and `removeFiles` both read those lists.
3. For a walked file without entries pass `[]`. Leaving the file out keeps its
   old rows.
4. Tables computed from the whole graph are marked stale by the deletion, so the
   next finalize recomputes them even if no file was walked.

Before the rule for incoming edges, a call into a removed method stayed in the
graph: `get_callees` served it and PageRank ranked the dead method (4p3sb).

Verify:
`npx vitest run tests/core/domains/trajectory/codegraph/symbols/provider-dead-symbols.test.ts`
