## Review of `feature` against `main` (1 commit, 8 files)

**Verdict: not ready to merge.** There is 1 major and 3 minor findings. Nothing
was posted.

### Major

**[major] Deleted files keep counting as subtypes**

**Now:** removing, renaming or ignoring a file leaves its rows in
`cg_type_supertypes`, because the cleanup list has no entry for that table
(`src/core/adapters/duckdb/file-graph-store.ts:218`):

```ts
  "cg_type_declarations",
```

**Why it matters:** `directSubtypeCount` includes classes that no longer exist,
and the stale rows stay until a full rebuild. By its code,
`tests/core/adapters/duckdb/removed-file-table-classification.test.ts` should
also fail on the new unlisted table.

**Suggestion:** add `"cg_type_supertypes"` to `REMOVED_FILE_REL_PATH_TABLES`,
and add a test that removes a subtype's file and checks that the count drops.

Rule: `recipes/trajectory/codegraph/remove-rows-of-deleted-code.md`

### Minor

**[minor] Declarations and their supertypes are saved in separate transactions**

**Now:** the supertype rows commit before the declaration write begins
(`src/core/adapters/duckdb/type-name-store.ts:140`):

```ts
    await replaceFileScopedRows(
```

**Why it matters:** if the second write fails, the two tables disagree until
that file is saved again.

**Suggestion:** split a helper out of `replaceFileScopedRows` that runs inside
an already open transaction, and call it in the declaration transaction. Calling
the current function there would hang, since it opens its own.

Rule: `recipes/adapters/duckdb/group-writes-in-transaction.md`

**[minor] The new join can slow every type-name read on a large project**

**Now:** matching either of two names is an OR condition, so only `language`
works as a plain equality key
(`src/core/adapters/duckdb/type-name-store.ts:242`):

```sql
JOIN cg_type_supertypes t ON t.language = s.language AND t.supertype IN (s.type_id, s.short_name)
```

**Why it matters:** each type may be compared with every supertype row of its
language, even though nothing outside the tests reads the count yet. I have not
measured the cost.

**Suggestion:** use two equality joins combined with `UNION`, as
`readFileTypeHeritage` does in
`src/core/adapters/duckdb/graph-analytics-store.ts`.

**[minor] A type can be counted as its own subtype**

**Now:** a namespaced `A::Error < Error` matches its own short name
(`src/core/adapters/duckdb/type-name-store.ts:242`).

**Why it matters:** that type reports a subtype it does not have. Types sharing
a short name such as `Error` or `Base` also all receive each other's subtypes.

**Suggestion:** exclude `t.type_id = s.type_id` from the join, and add that case
to `tests/core/adapters/duckdb/type-name-store.test.ts`.

### Observations

- No test checks that migration 077 fills the new table from existing
  declarations. The two migration tests changed here only add its filename to
  the expected list.
- `directSubtypeCount` has no production consumer in this branch.

### Project recipes

- `recipes/trajectory/codegraph/remove-rows-of-deleted-code.md` → **violated:**
  `file-graph-store.ts:213` list lacks the new table.
- `recipes/adapters/duckdb/group-writes-in-transaction.md` → **violated:**
  `type-name-store.ts:140` and `:145` are separate transactions.
- `recipes/adapters/duckdb/replace-rows-of-a-file.md` → followed: the new table
  uses `replaceFileScopedRows`.
- `recipes/adapters/duckdb/index-graph-table.md` → followed: no secondary index,
  and one set-based query.
- `recipes/maintenance/migration/database/add-graph-table-migration.md` →
  followed: `.ts` registered, and the `.sql` twin has the same SQL. I could not
  check that the twin was generated.
- `recipes/storage/change-stored-format.md` → followed: the migration backfills
  the table.
- `recipes/maintenance/migration/database/correct-released-migration.md` → not
  applicable: only a new entry is appended.
- `recipes/adapters/duckdb/add-daemon-operation.md` → not applicable: no new
  operation, and older-build daemons are restarted or refused writes.

### What was not checked

- **Tests were not run:** this checkout has no `node_modules`.
- **Naming, incomplete changes, cohesion, architecture, dependency norms and
  stale doc references:** not assessed, because this checkout has no code graph.
- **Callers and cycles:** taken from the existing index, so they may not reflect
  the branch. No cycles were listed under `adapters/duckdb`.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
