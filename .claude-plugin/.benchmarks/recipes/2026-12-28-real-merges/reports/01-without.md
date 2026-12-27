## Review of `feature` against `main` (1 commit, 39 files)

One major and one minor defect, plus naming notes. Fix the major one before
merging. I ran no tests, because this checkout has no `node_modules`, so
everything here comes from reading the code. Nothing was posted.

### [major] Deleted files keep counting as subtypes

**Now:** the new `cg_type_supertypes` table is keyed by `rel_path`
(`src/core/adapters/duckdb/type-name-store.ts:56`), but it isn't in the list of
tables cleared when a file is removed
(`src/core/adapters/duckdb/file-graph-store.ts:213`):

```ts
  "cg_identifiers",
  "cg_type_declarations",
  "cg_env_variable_reads",
```

**Why it matters:** after a subclass file is deleted or renamed away, its rows
stay, so the base type's `directSubtypeCount` stays too high.
`tests/core/adapters/duckdb/removed-file-table-classification.test.ts` should
also fail, since it requires every path-keyed table to be classified.

**Suggestion:** add `"cg_type_supertypes"` to `REMOVED_FILE_REL_PATH_TABLES`,
with a test that removes a subclass file and checks that the count drops.

### [minor] Declarations and their ancestor rows are saved separately

**Now:** `replaceTypeDeclarationsBulk` commits the ancestor rows in one
transaction and then the declarations in a second one
(`src/core/adapters/duckdb/type-name-store.ts:140`).

**Why it matters:** if the second write fails, the two tables disagree until
those files are written again.

**Suggestion:** write both tables inside one `session.transaction`.
`replaceFileScopedRows` opens its own transaction and can't be nested, so its
diff-and-write body needs to be callable without one.

### Naming

MISFIT

- `src/core/api/internal/ops/diff-families/declared-boundaries.ts:85` — [minor]
  `now` holds a boundary edge but reads as a time; rename to `edge` or
  `currentEdge`, following `CompiledBoundaryPolicy`
- `src/core/api/internal/ops/diff-families/declared-boundaries.ts:102` — [minor]
  same `now` for a boundary edge; rename the same way
- `src/core/api/internal/ops/review-edges-at-base.ts:120` — [minor] `walked`
  doesn't say it is a file extraction; rename to `extraction`, as in
  `CallEdgeResolutionRunner#buildCallContext`
- `src/core/api/internal/ops/review-edges-at-base.ts:213` — [minor] `sibling`
  holds an extraction, not a file; rename to `extraction`, as in
  `CallEdgeResolutionRunner#buildCallContext`

NEW_TERM

- `src/core/api/internal/ops/diff-families/declared-boundaries.ts:117` —
  `judgesByRuleSet` is a new term
- `src/core/api/internal/ops/review-edges-at-base.ts:188` — `withoutImports` is
  a new name for an extraction
- `src/core/api/internal/ops/review-edges-at-base.ts:216` — `sibling` here is a
  path, unlike the `sibling` extraction above
- `src/core/domains/language/typescript/resolver/ts-resolver.ts:533` —
  `targetRelPath` is a new term

conforming: 185; novel: 113

### Project rules

- `RECIPE recipes/maintenance/migration/database/add-graph-table-migration.md → followed:`
  migration 077 is a `.ts` string, registered, with a matching `.sql` file
- `RECIPE recipes/adapters/duckdb/group-writes-in-transaction.md → followed:`
  both writes use transactions, though two separate ones (the minor finding)
- `RECIPE recipes/trajectory/codegraph/classify-component-by-measurement.md → followed:`
  layers come from the project's declaration, not from folder names hardcoded in
  the check

### Observations

- **Commit message:** the single commit is titled for the subtype count, but
  most of it adds declared-boundary checks to the diff review. Release notes
  would miss that, so consider splitting it.
- **No consumer yet:** I found `directSubtypeCount` only in the store that fills
  it and in its type definition.
- **Short names:** subtypes also match on a type's short name, so same-named
  types in different namespaces share a count. The type's doc comment says
  matching works this way.
- **Architecture:** no new violations and no import cycles in the areas checked.
  One older facade bypass from `ts-resolver.ts` into `ts-external-call.ts` sits
  in a touched file.
- **History:** several touched files have a single author and a high share of
  bug-fix commits, notably `review-edge-overlay.ts`, `review-symbol-table.ts`
  and `review-edges-at-base.ts`.

### What this review did not cover

- **Per-file history:** 15 of about 29 source files were looked up, because of
  the skill's cap.
- **Tests:** there was no systematic coverage search. Usual companion tests for
  `diff-detector-run`, `architecture-section`, `review-edge-overlay` and
  `factory` are unchanged, though new higher-level boundary tests exist.
- **Callers and similar code:** callers were checked for only two methods, and
  the similar-code search failed with a stale-ID error.
- **Docs:** 16 doc sections cite changed code. None has a broken reference, but
  I didn't read them to check they're still accurate.
