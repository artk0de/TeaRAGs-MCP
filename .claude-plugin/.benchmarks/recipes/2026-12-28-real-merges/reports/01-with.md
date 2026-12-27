## Review of `feature` against `main` (a6c5a17, 39 files)

**Verdict: fix one major issue before merging.** The commit subject mentions
only the type-name supertype counts, but most of the diff adds declared-boundary
checks to diff review. You may want the message to say so. I found no defect in
the boundary logic by reading it. No tests were run, because the checkout has no
`node_modules`.

### Major

**[major] Deleted and renamed files keep counting as subtypes**

**Now:** removing a file leaves its rows in the new `cg_type_supertypes` table,
so its types are still counted under their parent
(`src/core/adapters/duckdb/file-graph-store.ts:218`):

```ts
  "cg_type_declarations",
```

**Why it matters:** the subtype count only grows as files move or disappear, and
the existing check in `removed-file-table-classification.test.ts` should fail on
the unlisted table.

**Suggestion:** add `"cg_type_supertypes"` to `REMOVED_FILE_REL_PATH_TABLES`,
beside `cg_type_declarations`.

Rule: `recipes/trajectory/codegraph/remove-rows-of-deleted-code.md`

### Minor

**[minor] A type can be counted as its own subtype**

**Now:** a declaration such as `class Billing::Error < Error` matches its own
short name (`src/core/adapters/duckdb/type-name-store.ts:242`):

```ts
           JOIN cg_type_supertypes t ON t.language = s.language AND t.supertype IN (s.type_id, s.short_name)
```

**Why it matters:** that type reports one more subtype than it has.

**Suggestion:** exclude `t.type_id = s.type_id` in the join, and add this case
to the counting test in `type-name-store.test.ts`.

**[minor] Declarations and their ancestors are saved in separate transactions**

**Now:** the ancestor rows commit first, then the declaration rows are written
in a second transaction (`src/core/adapters/duckdb/type-name-store.ts:140`).

**Why it matters:** a failure between the two leaves the tables disagreeing
until those files are walked again.

**Suggestion:** write both tables inside one `session.transaction`, using a form
of `replaceFileScopedRows` that does not open its own.

Rule: `recipes/adapters/duckdb/group-writes-in-transaction.md`

**[minor] New boundary tests build a git repository for every case**

**Now:** `git init` and a commit run in `beforeEach`
(`tests/core/api/internal/ops/review-changes-declared-boundaries.test.ts:67`),
and the moves test does the same per case
(`review-changes-declared-boundaries-moves.test.ts:79`).

**Why it matters:** repeated git processes slow the suite and can cause timeouts
when it runs in parallel.

**Suggestion:** build each history once with `copyGitRepoTemplate` from
`tests/core/__helpers__/git-repo-template.ts`.

Rule: `recipes/testing/test-with-real-git-repository.md`

**[minor] Resolver change re-pinned without saying why the version stayed**

**Now:** the TypeScript walker digest changed while its version stayed at 18,
and the commit has no body
(`tests/core/domains/language/capability/version-pins.json:119`).

**Why it matters:** nobody can tell whether existing indexes were meant to stay
current.

**Suggestion:** add `Versions: unchanged — <reason>` to the commit body, or bump
the walker version.

Rule: `recipes/language/bump-language-version.md`

### Naming

MISFIT

- src/core/api/internal/ops/diff-families/declared-boundaries.ts:85 — [minor] a
  boundary edge is called `now`, which hides what it holds; use `edge`, as in
  `CompiledBoundaryPolicy`
- src/core/api/internal/ops/diff-families/declared-boundaries.ts:102 — [minor]
  same `now` for a boundary edge; use `edge`, as in `CompiledBoundaryPolicy`
- src/core/api/internal/ops/review-edges-at-base.ts:120 — [minor] a file
  extraction is called `walked`, unlike its type; use `extraction`, as in
  `CallEdgeResolutionRunner#buildCallContext`
- src/core/api/internal/ops/review-edges-at-base.ts:213 — [minor] a file
  extraction parameter is called `sibling`; use `extraction`, as in
  `CallEdgeResolutionRunner#buildCallContext`

COLLISION

- none

NEW_TERM

- src/core/api/internal/ops/diff-families/declared-boundaries.ts:117 —
  `judgesByRuleSet` is new; it holds judges rather than rule sets, so keep it
- src/core/api/internal/ops/review-edges-at-base.ts:188 — `withoutImports` is
  new for a file extraction and reads clearly here
- src/core/api/internal/ops/review-edges-at-base.ts:216 — `sibling` is new for a
  path used to build an extraction
- src/core/domains/language/typescript/resolver/ts-resolver.ts:533 —
  `targetRelPath` is new here conforming: 185; novel: 113

### Project rules

```
RECIPE recipes/trajectory/codegraph/remove-rows-of-deleted-code.md → violated: file-graph-store.ts:218
RECIPE recipes/adapters/duckdb/group-writes-in-transaction.md → violated: type-name-store.ts:140
RECIPE recipes/testing/test-with-real-git-repository.md → violated: review-changes-declared-boundaries.test.ts:67
RECIPE recipes/language/bump-language-version.md → violated: version-pins.json:119
RECIPE recipes/adapters/duckdb/replace-rows-of-a-file.md → followed: uses replaceFileScopedRows
RECIPE recipes/maintenance/migration/database/add-graph-table-migration.md → followed: 077 is registered and has its .sql twin
RECIPE recipes/storage/change-stored-format.md → followed: 077 backfills from stored declarations
RECIPE recipes/adapters/duckdb/add-daemon-operation.md → followed: only an optional number was added to the result
RECIPE recipes/adapters/git/read-git-objects-in-bulk.md → followed: batch readers are closed in finally
RECIPE recipes/language/map-import-to-file.md → followed: the TypeScript disk probe is the stated exception
RECIPE recipes/trajectory/codegraph/classify-component-by-measurement.md → followed: rules come from the declared file
RECIPE recipes/trajectory/exclude-tests-from-query.md → followed: uses the shared non-production predicate
RECIPE recipes/trajectory/codegraph/key-by-file-and-symbol.md → not applicable: ancestors are matched by name across files on purpose
RECIPE recipes/processes/keep-event-loop-free.md → not applicable: no pass that would take seconds
RECIPE recipes/processes/import-core-on-startup-path.md → not applicable: the changed file is the full server
RECIPE recipes/testing/place-test-files-on-disk.md → followed: tests write under mkdtemp
RECIPE recipes/collections/address-physical-collection.md → followed: the alias is resolved before the database check
```

### Observations

- The new subtype join matches on either of two names. It may be slow on a large
  project, so check its query plan.
- Nothing outside the type store's test reads `directSubtypeCount` yet.
- `ts-resolver.ts` already imported a strategy's internal file instead of its
  index before this change.
- `review-symbol-table.ts:126` takes a parameter called `rows`;
  `indexedSymbolRows` would be clearer.

### Coverage limits

- **Similar code left unchanged:** not assessed, because the lookup failed.
- **Callers:** checked only for the changed `staleGeneratedFiles` signature.
- **History signals:** collected for 15 of the source files; I read the whole
  source diff.
- **Cycles:** the change introduces none; some older ones remain.
- **Docs:** no contradiction surfaced, but I did not reread the sections that
  mention changed files.
- **Index:** it was built at a different commit from this tree, and I did not
  reindex.
- **Not judged for naming:** tests and the `.sql` file.

Nothing was posted.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
