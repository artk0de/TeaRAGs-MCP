## Review of `feature` against `main`: 1 major, 3 minor

**The major finding should block the merge.** The branch has one commit,
`feat(codegraph): type name rows carry how many types extend them`.

### Major

**[major] Deleted and renamed files keep counting as subtypes**

**Now:** removing a file clears its type declarations but leaves its rows in the
new `cg_type_supertypes` table
(`src/core/adapters/duckdb/file-graph-store.ts:218`):

```ts
  "cg_type_declarations",
```

**Why it matters:** `directSubtypeCount` keeps including classes that no longer
exist, and a rename can count the same class under both its old and new names.

**Suggestion:** add `"cg_type_supertypes"` to `REMOVED_FILE_REL_PATH_TABLES`;
`tests/core/adapters/duckdb/removed-file-table-classification.test.ts` should
fail until you do.

Rule: `recipes/trajectory/codegraph/remove-rows-of-deleted-code.md`

### Minor

**[minor] A failed write can leave the two type tables disagreeing**

**Now:** ancestor rows are committed in their own transaction before the
declarations are written (`src/core/adapters/duckdb/type-name-store.ts:140`):

```ts
    await replaceFileScopedRows(
      this.session,
      CG_TYPE_SUPERTYPES_TABLE,
      entries.map(({ relPath, rows }) => ({ relPath, rows: typeSupertypeRows(rows) })),
    );
    return this.session.transaction(async () => {
```

**Why it matters:** if the second transaction fails, subtype counts describe
files whose declarations were never updated.

**Suggestion:** write both tables inside one transaction;
`replaceFileScopedRows` opens its own, so it needs a variant that can run inside
an existing one, not a nested call.

Rule: `recipes/adapters/duckdb/group-writes-in-transaction.md`

**[minor] The TypeScript resolver was re-pinned without saying why its version
stays the same**

**Now:** the walker digest in
`tests/core/domains/language/capability/version-pins.json` changed, the version
is still 18, and the commit has no body.

**Why it matters:** a reader can't tell whether existing indexes need a graph
recompute.

**Suggestion:** add a `Versions: unchanged — <reason>` line to the commit body.
The likely reason is that index runs never set `projectFileExists`.

Rule: `recipes/language/bump-language-version.md`

**[minor] The new boundary tests build a git repository for every case**

**Now:**
`tests/core/api/internal/ops/review-changes-declared-boundaries.test.ts:67` runs
`git init` and commits in `beforeEach`. The `-moves` test file builds its
repositories the same way, through a helper.

**Why it matters:** this pattern has caused timeouts when the full suite runs in
parallel.

**Suggestion:** build each repository once with `copyGitRepoTemplate` from
`tests/core/__helpers__/git-repo-template.ts` and give each test a copy.

Rule: `recipes/testing/test-with-real-git-repository.md`

### Naming

MISFIT

- src/core/api/internal/ops/diff-families/declared-boundaries.ts:85 — [minor]
  `now` holds a `BoundaryEdge` but says only when; the type is lost at the point
  of use; rename to `edge` or `edgeNow`, as in CompiledBoundaryPolicy
- src/core/api/internal/ops/diff-families/declared-boundaries.ts:102 — [minor]
  the local `now` has the same problem; rename to `edgeNow`, as in
  CompiledBoundaryPolicy
- src/core/api/internal/ops/review-edges-at-base.ts:120 — [minor] `walked`
  describes a step, not the value; rename to `extraction`, as in
  CallEdgeResolutionRunner#buildCallContext
- src/core/api/internal/ops/review-edges-at-base.ts:213 — [minor] `sibling`
  holds a file extraction; rename to `extraction` or `siblingExtraction`, as in
  CallEdgeResolutionRunner#buildCallContext

NEW_TERM

- src/core/api/internal/ops/diff-families/declared-boundaries.ts:117 —
  `judgesByRuleSet` is new wording; the nearby term `ruleSets` means something
  else, so keep it
- src/core/api/internal/ops/review-edges-at-base.ts:188 — `withoutImports` is an
  extraction; `extractionWithoutImports` would say so
- src/core/api/internal/ops/review-edges-at-base.ts:216 — `sibling` is a path;
  `siblingPath` would say so
- src/core/domains/language/typescript/resolver/ts-resolver.ts:533 —
  `targetRelPath` is new against `target` or `importedFile`; no change needed

conforming: 185; novel: 113

### Observations

- **Commit message:** it mentions only subtype counts. Most of the 39 files add
  declared-boundary checking to change review, so consider splitting the commit
  or describing both.
- **Unused field:** nothing outside the store and its test reads
  `directSubtypeCount`.
- **Same-named types:** the count matches ancestors by name, so two unrelated
  `Base` classes share subclasses. Two same-named subclasses in different files
  count once.
- **Existing import leak:** `ts-resolver.ts` imports
  `strategies/ts-external-call.ts` directly instead of through
  `strategies/index.ts`. This predates the branch; since you're editing the
  file, adding one export and retargeting the import is cheap.
- **No new cycles or layer breaches** were reported for this change.

### Project recipes

- `remove-rows-of-deleted-code` → violated: `file-graph-store.ts:218` (major
  above)
- `group-writes-in-transaction` → violated: `type-name-store.ts:140`
- `bump-language-version` → violated: commit has no `Versions:` line
- `test-with-real-git-repository` → violated:
  `review-changes-declared-boundaries.test.ts:67`
- `replace-rows-of-a-file` → followed: uses `replaceFileScopedRows`
- `add-graph-table-migration`, `change-stored-format` → followed: migration 077
  is registered and fills the table from stored rows
- `read-git-objects-in-bulk`, `run-git-command` → followed: batch readers,
  closed in `finally`
- `place-test-files-on-disk` → followed: `mkdtemp` directories
- `import-core-on-startup-path` → followed: `factory.ts` builds the full server
- `index-graph-table` → followed: no new index
- `map-import-to-file` → followed: the disk probe is passed in per review
- `keep-event-loop-free`, `key-record-by-source-identifier` → followed: bounded
  loops and computed keys
- `key-by-file-and-symbol` → not applicable to the finding list: the name
  matching is deliberate (see same-named types)
- `correct-released-migration`, `refill-whole-table`, `join-on-optional-key`,
  `add-daemon-operation`, `classify-component-by-measurement`,
  `exclude-tests-from-query` → not applicable: the diff doesn't do what they
  govern

### What this review didn't cover

- **Tests weren't run:** `vitest` isn't installed in this checkout, so the
  expected test failure comes from reading the code.
- **File history:** I didn't assess bug-prone files or single-owner style.
- **Index freshness:** the index is behind the working tree, so results that
  depend on it may miss recent changes. I didn't reindex.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
