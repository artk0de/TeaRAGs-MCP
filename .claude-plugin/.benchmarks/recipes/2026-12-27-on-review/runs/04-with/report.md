## Review: current branch against `main`

One commit (`4b672e7`), 5 files. There is one major finding, and I'd fix it
before merging. I traced it in the code but did not reproduce it by running
anything.

### [major] Skipped LFS pointers are not recorded, so they look like lost files

**Now** (`src/core/domains/ingest/pipeline/file-ingestor.ts:46`):

```ts
const DETERMINISTIC_SKIP_REASONS: Partial<
  Record<PreParseSkipReason, RecordedSkipReason>
> = {
  secrets: "secretsGate",
  compiled: "compiled",
};
```

`lfs-pointer` has no entry, so `SourceFileIngestor#ingest` returns without
saving a skip record. The map is `Partial`, so the type allows the omission.

**Why it matters:** the file is listed as indexed but has nothing stored for it.
Index status can then report it as lost, and each later incremental run can pick
it up for repair and skip it again (`sync/index-holes.ts`,
`ReindexPipeline#repairIndexHoles`).

**Suggestion:**

- Add an `"lfsPointer"` value to `DeterministicSkipReason` in
  `src/core/types.ts`, and map `"lfs-pointer"` to it in the table above.
- Update the list of reasons in the header comment of
  `sync/skipped-file-store.ts`.
- Add a case to `file-processor-skipped-files.test.ts`, like the one for
  compiled bundles. The new test passes no skip store, so it cannot catch this.

### Project rules

- `RECIPE recipes/ingest/pipeline/skip-a-file.md → violated: file-ingestor.ts:46`
  (the finding above).
- `RECIPE recipes/testing/place-test-files-on-disk.md → followed: the new test uses a temporary directory and cleans it up`.
- `RECIPE recipes/language/bump-language-version.md → not applicable: the new check runs before parsing and does not change the chunker itself`.
  I did not run the version-pin test.

### Observations

- **Pointers indexed earlier:** an incremental run does not revisit unchanged
  files, so any pointer content already in an index should stay until the file
  changes or a full reindex.
- **Stale note:** `src/core/domains/ingest/CLAUDE.md` still lists only `secrets`
  and `compiled` as content-based skips.
- **Nothing else found:** the other caller of the shared check,
  `buildFileChunkPoints`, now returns no chunks for a pointer, which matches
  ingest. The new module imports nothing, so it cannot create an import cycle.

### Naming

Not assessed: this checkout has no code graph.

conforming: n/a; novel: n/a

### Not checked

- **Tests and type check:** neither ran, because the checkout has no installed
  dependencies.
- **Graph-based checks:** incomplete changes, cohesion, architecture, dependency
  norms and stale doc references were also unavailable without the code graph.
- **Similar code elsewhere:** I did not run a search for sibling code that
  should have changed too.
- **Index freshness:** I did not check it. Caller results come from the existing
  index.

Nothing was posted.
