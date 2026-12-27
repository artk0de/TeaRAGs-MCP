## Review of `feature` against `main` (one commit, `a7da4fe`)

**Don't merge yet:** the new table is never cleared when a file is removed. I
found this by reading the code; I ran no tests because this checkout has no
`node_modules`.

### Major

**1. `src/core/adapters/duckdb/file-graph-store.ts:213`: removed files leave
rows in `cg_type_supertypes`** `cg_type_supertypes` isn't in
`REMOVED_FILE_REL_PATH_TABLES`, so a deleted or renamed file's classes still
count as subtypes, and a rename can count the old and new class names together.
`tests/core/adapters/duckdb/removed-file-table-classification.test.ts` should
also fail, since it rejects any table with a path column that nobody has
classified. **Fix:** add `"cg_type_supertypes"` next to `"cg_type_declarations"`
in that list, mention it in the comment above, and add a test that removes a
subclass file and checks that the count drops.

### Minor

**2. `src/core/adapters/duckdb/type-name-store.ts:140`: the two tables are
written in separate transactions** The supertype rows commit before the
declarations transaction starts. If the second write fails, or a read lands
between them, the counts disagree with the stored declarations. **Fix:** split
`replaceFileScopedRows` so its body can run inside the existing transaction.
Don't just move the call inside, because it opens a transaction of its own and
the session doesn't appear to support nesting.

**3. `src/core/adapters/duckdb/type-name-store.ts:239`: the subtype count
ignores `excludePaths`** The query leaves changed files out of the listed types,
but their classes still count as subtypes. A diff-scoped read can therefore
count the very change being reviewed as existing evidence. **Fix:** apply the
same path exclusion to `t.rel_path` in the `subtypes` step and test it. If
counting them is intended, say so on `directSubtypeCount`.

### Observations

- **Shared short names:** matching on the short name means two `Base` classes in
  different modules each get all the children written as `Base`. The field's
  comment allows short-name matching, but treat the number as an upper bound in
  that case.
- **No reader yet:** nothing in `src/` reads `directSubtypeCount`, while every
  `readTypeNameRows` caller now pays for the extra join.
- **Test gaps:** the new test covers counting, test-file exclusion and language
  separation. It doesn't cover file removal, re-writing a file whose ancestors
  changed, or filling the table from existing data in migration 077.

### Naming

MISFIT

- not assessed COLLISION
- not assessed NEW_TERM
- not assessed

conforming: n/a; novel: n/a

### Not assessed

- **Branch-level checks:** naming, incomplete change, cohesion, architecture,
  dependency norms and stale docs didn't run, because this checkout has no code
  graph.
- **Import cycles:** the existing index shows none under `adapters/duckdb`, but
  it may not include this branch, and Rust edges are only partly covered.
- **Project recipes:** the recipe check ran and flagged nothing.

Nothing was posted.
