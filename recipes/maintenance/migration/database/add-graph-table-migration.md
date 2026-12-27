---
when:
  - add a table or a column to the code graph database
  - a new SQL migration passes in tests and does nothing in production
  - write a schema change for DuckDB
  - convert or clean up rows already stored in the code graph database
  - '"table does not exist" in production although tests see the new table'
when_on_review:
  - the diff adds a file to the database migrations directory or an element to
    DATABASE_MIGRATIONS
  - the diff adds, changes or removes a table, column or index of the graph
    database
  - the diff rewrites or deletes stored graph rows as a one-time conversion
what:
  Write the migration as a .ts string, register it in DATABASE_MIGRATIONS and
  generate its .sql twin with npm run gen:migration-sql, never write the .sql by
  hand
tags: [migration, duckdb]
paths:
  - "src/core/domains/maintenance/migration/database/**"
---

# A migration of the graph database

1. `migrations/<NNN>-<name>.ts` with the next free number:

```ts
export const SQL_074_CG_DROP_LEGACY_DOC_INDEXES = `
DROP INDEX IF EXISTS idx_cg_doc_edges_target_symbol;
`;
```

2. `migrations/index.ts`: import it and append to `DATABASE_MIGRATIONS`:

```ts
{ filename: "074-cg-drop-legacy-doc-indexes.sql", sql: SQL_074_CG_DROP_LEGACY_DOC_INDEXES },
```

3. `npm run gen:migration-sql` writes the `.sql` twin.

A comment for the SQL belongs inside the string, or the twin differs.

When the statement depends on what the database contains, export an object with
`run(client)` instead; it has no twin. Work that cannot run inside a transaction
goes to its `prepare(client)`, which runs at every open and so must be
repeatable. Example: `069-cg-storage-format-2.ts`.

## Why

Production loads only the array. The `.sql` files are read by tests that pass a
directory, and the build does not copy them. A migration that exists only as
`.sql`, or is missing from the array, is green in those tests and never runs for
a user.

## Verify

`npx vitest run tests/core/domains/maintenance/migration/database/sql-twins.test.ts`
and a test that migrates a database in the old layout.
