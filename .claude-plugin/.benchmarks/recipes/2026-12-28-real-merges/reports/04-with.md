## Review: `feature` against `main` (commit 3572bc7)

**Don't merge yet: there are two major problems.** I found both by reading the
code. I couldn't run the tests because this checkout has no `node_modules`.

**[major] Skipped LFS pointers are never recorded, so they look like lost
files**

**Now:** a pointer is skipped, but its reason has no entry in the table that
saves skips (`src/core/domains/ingest/pipeline/file-ingestor.ts:46`):

```ts
const DETERMINISTIC_SKIP_REASONS: Partial<
  Record<PreParseSkipReason, RecordedSkipReason>
> = {
  secrets: "secretsGate",
  compiled: "compiled",
};
```

**Why it matters:** later incremental runs count each pointer as a file missing
from the index, scan the stored paths, re-read it and skip it again.

**Suggestion:** add an LFS value to `DeterministicSkipReason` in
`src/core/types.ts`, map `"lfs-pointer"` to it, and extend
`file-processor-lfs-pointer.test.ts` to pass a skip store and check the record.

Rule: `recipes/ingest/pipeline/skip-a-file.md`

**[major] Java and Kotlin edges change, but no version number moves**

**Now:** the branch adds new file dependencies for both languages and only
refreshes the digests in `version-pins.json`. The numbers stay as they were
(`java/capability.ts:75`, `kotlin/capability.ts:36`):

```ts
versions: { chunking: 1, walker: 6, codegraphSchema: 2 },
versions: { chunking: 1, walker: 2, codegraphSchema: 2 },
```

**Why it matters:** owners of existing indexes aren't told to rebuild the graph,
so unchanged files keep the old, incomplete dependencies.

**Suggestion:** bump `versions.walker` for Java and Kotlin, check whether the
shared one needs it for the `kernel/` changes, and re-pin. If these numbers were
already raised since the last release, say so in the commit body instead; I
couldn't check that from this history.

Rule: `recipes/language/bump-language-version.md`

**[minor] Incremental runs can leave Java and Kotlin dependencies out of date**

**Now:** a file's imports are now answered from what other files declare
(`resolution-runner.ts:741`). I found nothing that re-resolves an unchanged
importer when those declarations change.

**Why it matters:** if you add a class to a package imported with `.*`, the file
using it may get no dependency on it until that file is edited.

**Suggestion:** re-resolve affected importers, following
`extractHierarchyDependents` in `symbols/provider.ts`, and test a two-run case
with `jvmFileEdgesOf`.

Rule: `recipes/trajectory/codegraph/refresh-unchanged-callers.md`

**[minor] The commit message covers only a small part of the commit**

**Now:** the commit is titled
`feat(ingest): leave Git LFS pointers out of the index`, but most of its 2,651
added lines are Java and Kotlin import resolution.

**Why it matters:** release notes and later history searches will miss that
feature.

**Suggestion:** split it into an LFS commit and a separate Java/Kotlin commit.

### Naming

MISFIT

- none COLLISION
- none NEW_TERM
- `src/core/domains/language/kernel/jvm-import-file-edges.ts:47` —
  `JvmImporterScope` is a new term; no rename needed, since it covers Java and
  Kotlin conforming: 299; novel: 194

### Project rules

- `recipes/ingest/pipeline/skip-a-file.md` → violated: `file-ingestor.ts:46`
- `recipes/language/bump-language-version.md` → violated:
  `java/capability.ts:75`
- `recipes/trajectory/codegraph/refresh-unchanged-callers.md` → violated:
  `resolution-runner.ts:741`
- `recipes/trajectory/codegraph/add-run-wide-map.md` → followed: the new map is
  registered, saved and passed to resolvers
- `recipes/language/memoize-within-run.md` → followed: the package index is
  cached per run
- `recipes/language/key-record-by-source-identifier.md` → followed: the new
  run-wide record uses `createIdentifierRecord`
- `recipes/language/read-field-from-syntax-node.md` → followed: the edge tests
  run the real extraction path
- `recipes/storage/change-stored-format.md` → followed: the new stored field
  needs no migration, only the rebuild covered above
- `recipes/processes/keep-event-loop-free.md` → not applicable: one linear pass
  per run, though I didn't time it
- `recipes/testing/place-test-files-on-disk.md` → followed: the new test helper
  writes to a temporary directory and removes it

I didn't open the other listed rules. From their review conditions, I judged
them not to apply.

### Other observations

- `src/core/domains/ingest/CLAUDE.md` lists the content skips without the LFS
  one.
- I saw no newly introduced architecture violations or cycles.

### Limits of this review

- **Index:** it lags the checkout, and I didn't reindex.
- **Not assessed:** bug-fix history and single-author risk, because git data was
  still loading.
- **Partly checked:** callers for only two symbols. Test coverage and
  contradictions with docs got a light look.
- **Earlier report:** one of my doc searches returned a saved review under
  `.claude-plugin/.benchmarks/` that appears to cover this change and names the
  LFS problem. I confirmed that problem in the code myself. If that folder holds
  benchmark answers, keep it out of the index for future runs.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
