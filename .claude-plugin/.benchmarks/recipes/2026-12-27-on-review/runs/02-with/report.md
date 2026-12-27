## Review: `feature` against `main`

**Don't merge yet.** There is 1 major finding and no minor ones. The branch is
one commit, `910029b`, which stores doc target snapshot lines as JSON text.

**[major] Databases that already ran migration 075 never get the `lines_json`
column**

**Now:** the branch edits an existing migration, so a database that already
recorded it keeps the old `lines` column while reads and inserts ask for
`lines_json`
(`src/core/domains/maintenance/migration/database/migrations/075-cg-doc-target-snapshots.ts:21`):

```sql
  hash       VARCHAR PRIMARY KEY,
  lines_json VARCHAR NOT NULL
```

**Why it matters:** migrations are skipped by file name
(`src/core/domains/maintenance/migration/database/runner.ts`), so on upgraded
databases reading snapshots for `review_docs` and writing new ones will fail on
the missing column, while fresh test databases still pass.

**Suggestion:** restore 075 (`.ts`, `.sql` and its test) and add a `077-…`
migration that creates the new table, copies each row with `lines` converted to
JSON text, drops the old table and renames the new one, with a test that starts
from a database holding rows in the old layout.

Rule: `recipes/maintenance/migration/database/correct-released-migration.md`

### Project rules checked

- `RECIPE recipes/maintenance/migration/database/correct-released-migration.md`
  → violated: `075-cg-doc-target-snapshots.ts:21` and its `.sql` twin
- `RECIPE recipes/storage/change-stored-format.md` → violated: the table shape
  changes with no migration for existing data (same finding)
- `RECIPE recipes/maintenance/migration/database/add-graph-table-migration.md` →
  followed: the `.ts` string and `.sql` twin match, and the array entry is
  unchanged
- `RECIPE recipes/adapters/duckdb/group-writes-in-transaction.md` → followed:
  the insert still runs inside the caller's transaction, as its doc comment
  states
- `RECIPE recipes/testing/place-test-files-on-disk.md` → followed: the migration
  test creates its database under `mkdtemp`

### Observations

- **Release status:** I couldn't tell whether 075 has been published, because
  `main`'s history for it is a single `base` commit. The project's migration
  rule allows editing unpublished migrations, but still says never to edit an
  applied database migration. Any database already built from `main` is affected
  either way.
- **Callers:** snapshot reads reach `review_docs` through `DuckDbGraphClient`.
  Both write paths go through the changed insert. I found no other code that
  reads the old column.
- **Docs and cycles:** the doc search surfaced nothing that the change
  contradicts apart from the migration rule. No import cycles came up in the two
  touched source directories.

### Not assessed

- **Naming, incomplete changes, cohesion, architecture, dependency norms and
  stale doc references:** the change review reported that this checkout has no
  code graph.
- **Test run:** I didn't run the tests, and the checkout has no `node_modules`.
  The upgrade failure comes from reading the migration runner, not from
  reproducing it.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
