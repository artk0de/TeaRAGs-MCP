---
when:
  - fix a mistake in an earlier schema migration
  - old databases still have an index that new ones do not
  - rename or tidy up an existing migration file
  - change the schema script that shipped in the last release
  - fresh databases are fine but upgraded ones still have the wrong column
when_on_review:
  - the diff edits, renames or deletes an existing migration file
  - the diff changes or removes an existing entry of DATABASE_MIGRATIONS, its
    filename included
  - the diff adds a migration that drops or alters what an earlier migration
    created
what:
  Add a new migration that repairs the result, never edit or rename one that has
  already run anywhere
tags: [migration, duckdb]
paths:
  - "src/core/domains/maintenance/migration/database/migrations/**"
---

# Repairing an applied migration

The ledger table `schema_migrations` records a migration by its file name.

- An edited file is not run again: databases that already have its name keep the
  old result, fresh ones get the new result.
- A renamed file is run again on every existing database.

So add the next number and make it safe for both states:

```sql
DROP INDEX IF EXISTS idx_cg_doc_edges_target_symbol;
```

That is `074-cg-drop-legacy-doc-indexes.ts`. Say in its comment which migration
it repairs and that it does nothing on a fresh database.

## Why

Migration 070 shipped with four secondary indexes and was then edited in place
to drop them. Every test creates a fresh database, so all were green. Databases
migrated before the edit kept the indexes, one of them drifted, and a full
rebuild of doc references ended with "Failed to delete all rows from index" and
an invalidated database (bd tea-rags-mcp-4o7k9).

## Verify

In the test, run the migrations up to the faulty one in its old form, insert
rows, then apply the rest and check the schema. Run it on a fresh database too.
`git log --oneline -- <file>` shows whether a migration has already landed.
