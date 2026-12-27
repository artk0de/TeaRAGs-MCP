## Review: `910029b` against `main`

**Verdict: don't merge yet.** There is one major issue and two minor ones.

### Major

**`src/core/domains/maintenance/migration/database/migrations/075-cg-doc-target-snapshots.ts:19`**

This edits an existing migration in place, but `runMigrations` in `runner.ts`
skips any filename already recorded in `schema_migrations`. A database that
already ran the old version keeps the `lines` column, so the new reads and
inserts of `lines_json` will fail there. Restore both 075 files, and add a `077`
migration that rebuilds the table with `lines_json`, copying existing rows with
`CAST(to_json(lines) AS VARCHAR)`, plus a test that upgrades a database holding
old-format rows.

🤖 tea-rags mr-review agent

### Minor

**`src/core/domains/maintenance/migration/database/migrations/075-cg-doc-target-snapshots.ts:14`**

[minor] The new note gives "a string object per line on every read" as a cost of
the old column, but `JSON.parse` in `readDocTargetSnapshots` still creates a
string for every line it returns. The commit is labelled `perf` and I saw no
measurement in it, so the read-side gain is unproven. Measure it, or limit the
rationale to the casts on insert.

🤖 tea-rags mr-review agent

**`docs/superpowers/specs/2026-12-20-doc-drift-surface-targets-design.md:171`**

[minor] The design spec still describes the table as `lines VARCHAR[]`. Anyone
working from it would expect the old schema. Update it to `lines_json VARCHAR`
and name the migration that makes the change.

🤖 tea-rags mr-review agent

### Naming

Not assessed: this checkout has no code graph.

MISFIT / COLLISION / NEW_TERM: none reported, because nothing was judged.

conforming: n/a; novel: n/a

### Observations

- **Callers:** the signatures of the two changed methods are unchanged. The
  callers I found are the client's delegating read and the two snapshot write
  paths.
- **Tests:** the store tests cover the round trip, and the new 450-row case
  covers inserts split into batches. The migration test starts from a database
  at 074, so it can't catch the upgrade problem above.
- **Cycles:** none found in the touched directories. This comes from the
  existing index, not a graph of this checkout.

### Coverage of this review

- **Not assessed:** naming, incomplete changes, cohesion, architecture,
  dependency norms and code-to-doc references, all for lack of a code graph for
  this checkout.
- **Project recipes:** none were triggered.
- **Tests:** I did not run them, and I did not try the upgrade failure or the
  suggested SQL against a real database.

Nothing was posted.
