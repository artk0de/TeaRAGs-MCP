---
when:
  - speed up a lookup in the graph database
  - decide whether a new graph table needs an index
  - old rows survive a delete that should have matched them
  - incremental graph writes got much slower after an index was added for reads
  - drop or rebuild an index of the graph database
when_on_review:
  - the diff adds, drops or rebuilds an index of a cg_* table
  - the diff adds a query to a cg_* table that runs once per file or per symbol
what:
  Do not add a secondary index to a graph table that is rewritten by file unless
  a measurement on a large project pays for it; prefer one set-based query over
  many lookups
tags: [duckdb, performance, migration]
paths:
  - "src/core/adapters/duckdb/**"
  - "src/core/domains/maintenance/migration/database/**"
---

# Indexes on graph tables

First replace a query per file or per symbol by one query with `IN (...)` or a
join. DuckDB scans half a million rows in about a millisecond.

An index is justified when all of this is true:

- a query filters by that single column;
- it runs many times per run and cannot be one set-based query;
- you measured both the read and the write on a large project;
- the numbers stand in the migration that creates it.

The primary key does not replace an index: DuckDB never uses a composite key to
find rows.

If the table keeps an index and its rows change often, rebuild the index after
the write, as `DuckDbResidualEdgeStore#applyModelEdges` does.

In a migration put DROP INDEX and CREATE INDEX of the same index into two
migrations. In one transaction the commit kills the process (see migration 067).

Dropping an index for good: drop all secondary indexes of the table or none.
With one of them gone, the delete reaches rows that the damaged others do not
know, and DuckDB invalidates the whole database.

## Why

An index gets out of step with its table when a run is killed during a write.
After that `DELETE ... WHERE rel_path = ?` finds nothing, reports no error, and
the file's symbols stop being updated. A forced recompute crashed on the
leftovers (bd tea-rags-mcp-oucyv). Later an index that had been kept went out of
step from ordinary updates, and the next delete invalidated the database (bd
tea-rags-mcp-m7png). On `cg_symbols` 256 deletes took 264 ms without the indexes
and 301 ms with them.

The measurements and the list of indexes that earned their place are in
`src/core/domains/maintenance/migration/database/migrations/019-cg-drop-unearned-secondary-indexes.ts`.
