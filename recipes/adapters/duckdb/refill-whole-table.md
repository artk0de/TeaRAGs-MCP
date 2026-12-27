---
when:
  - recompute a whole table of the graph database on every run
  - throw away all graph data of one kind and build it anew
  - the graph database file keeps growing although the row count does not
  - store freshly computed page ranks of all symbols in place of the old ones
  - every reindex leaves the .duckdb file bigger although the code did not
    change
when_on_review:
  - the diff adds or changes a write that replaces all rows of a cg_* table
  - the diff adds a DELETE without WHERE, a DROP TABLE, a CREATE OR REPLACE
    TABLE or a recreateEmptyTable call
what:
  Empty a table that is rewritten as a whole with session.recreateEmptyTable
  inside the transaction of the refill, never with DELETE FROM without WHERE
triggers:
  - "CREATE OR REPLACE TABLE"
check: "recreateEmptyTable("
tags: [duckdb, storage, performance]
paths:
  - "src/core/adapters/duckdb/**"
---

# Rewriting a whole table

```ts
await this.session.transaction(async () => {
  await this.session.recreateEmptyTable("cg_temporal_files");
  await this.session.insertBatched(
    "cg_temporal_files",
    ["rel_path", "bundle_count", "partner_count", "last_changed_at"],
    files.map((f) => [
      f.relPath,
      f.bundleCount,
      f.partnerCount,
      f.lastChangedAt,
    ]),
  );
});
```

`DuckDbGraphSession#recreateEmptyTable` drops the table and builds it again from
its own catalog definition, so keys and indexes survive.

- Keep the call and the refill in one transaction. A failed refill then brings
  the old table back.
- Do not use `CREATE OR REPLACE TABLE ... AS`: it loses the primary key.
- Do not repeat the table definition in code; the migrations own it.
- Rows of a few files only? Do not recreate, write a diff instead.

## Why

DuckDB removes deleted rows at a checkpoint only from tables without an index,
and the `cg_*` tables have a primary key. After eight rewrites with
`DELETE FROM` the file held nine generations. One database was 1.22 GB with 287
MB of live data (bd tea-rags-mcp-dvzdm).

## Verify

`npx vitest run tests/core/adapters/duckdb/wholesale-table-reclaim.test.ts`

Example: `src/core/adapters/duckdb/temporal-cochange-store.ts`.
