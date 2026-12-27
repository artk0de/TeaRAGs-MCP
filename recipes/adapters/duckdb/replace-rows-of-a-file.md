---
when:
  - save the new rows of a file that was indexed before
  - update the graph after one source file changed
  - the graph database process dies with a duplicate key error
  - indexing a changed file again fails with a duplicate primary key on commit
  - keep a new kind of fact about each source file in the graph database
when_on_review:
  - the diff adds or changes a write of the rows of particular files to a cg_*
    table
  - the diff adds a DELETE from a cg_* table that filters by a file path column
  - the diff adds a column to a cg_* table whose rows are written per file
what:
  Write the difference with applyScopedRowDiff, or replaceFileScopedRows for a
  table without a key; never DELETE the file's rows and INSERT them again
triggers:
  - 'rel_path = ?", ['
check: "ScopedRow"
tags: [duckdb, storage, codegraph]
paths:
  - "src/core/adapters/duckdb/**"
---

# Replacing the rows of a file

A table with a primary key, inside `session.transaction`:

```ts
await this.session.applyScopedRowDiff(
  "cg_symbols_files",
  "rel_path", // scope column
  relPaths, // every file being written, also one that has no rows now
  keyColumns,
  valueColumns,
  rows, // each row: [...keys, ...values]
);
```

A table without a key:

```ts
import { replaceFileScopedRows } from "./file-scoped-row-replace.js";

return replaceFileScopedRows(
  this.session,
  CG_IDENTIFIERS_FILE_SCOPED_TABLE,
  entries,
);
```

`replaceFileScopedRows` opens its own transaction. Do not call it inside another
one.

- A file with an empty row list must still be in the scope, or its old rows
  stay.
- When another writer owns some rows of the scope, name them in `retainedWhere`.
- Leave a column out of `valueColumns` when a later pass fills it, such as
  `cg_symbols.chunk_id`, and reset it there. Listed here, it would be wiped by
  each write.
- Within one batch the first row of a key wins. Do not put the same file into a
  batch twice.
- Take the scope and the keys from the path of the file, not from the symbol id
  alone: two files may hold the same symbol id.

## Why

DELETE plus INSERT of the same keys in one transaction looks right and passes
tests. When the commit fails, DuckDB puts the deleted rows back over the new
ones and aborts the process; JavaScript cannot catch it. It killed the daemon 9
times on one project (bd tea-rags-mcp-8l8d3). The fix covered five tables, and
the same shape had to be found again in `cg_symbols` (bd tea-rags-mcp-a2o81,
tea-rags-mcp-tslvq). Rewriting equal rows also leaves dead versions, and the
file grew 4.3 times (bd tea-rags-mcp-dvzdm).

## Verify

Write the same file twice and compare, as
`tests/core/adapters/duckdb/file-graph-row-churn.test.ts` does.
