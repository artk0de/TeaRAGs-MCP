## Review: `feature` against `main`

**One major problem to fix before merging.** The pointer detection itself looks
correct from reading it, but skipped pointer files aren't recorded as deliberate
skips.

### Major

**`src/core/domains/ingest/pipeline/file-ingestor.ts:45`: pointer files will be
treated as lost files**

The new skip reason is missing from `DETERMINISTIC_SKIP_REASONS`, so a pointer
file is saved in the snapshot with no points and no record of why. Once index
stats are current, status counts it as a missing file, and each incremental run
re-ingests it only to skip it again. An older skip record for the same path,
such as a secrets one, also stays in place.

**Fix:**

- Add `"lfs-pointer": "lfsPointer"` to that map.
- Add `"lfsPointer"` to `DeterministicSkipReason` in `src/core/types.ts`, and to
  the reason list at the top of `sync/skipped-file-store.ts`.
- Add a case to
  `tests/core/domains/ingest/pipeline/file-processor-skipped-files.test.ts`,
  next to the compiled-bundle one. The new test passes no skip store, so it
  can't catch this.

### Minor

**`scripts/spikes/zero-chunk-probe.ts:36`: the script's reason type no longer
covers every result**

The script assigns the result of `sourceContentSkipReason` to `ZeroChunkReason`,
which has no value for a pointer, so `npm run type-check:scripts` should now
fail. Add `"lfsPointer"` to the type, and map `"lfs-pointer"` to it where
`"secrets"` is mapped to `"secretsGate"`.

### Observation

`src/core/domains/ingest/CLAUDE.md` still lists only the secrets and
compiled-bundle content skips. Add the pointer skip in the same change.

### Coverage of this review

- **Not run:** I ran no tests or type checks, as this checkout has no
  `node_modules`. Both findings come from reading the code.
- **Naming:** not assessed, because this checkout has no code graph.
- **Other diff-wide checks:** incomplete changes, cohesion, architecture,
  dependency norms and stale doc references were not assessed for the same
  reason. The project recipe check ran and matched nothing.
- **Callers and cycles:** these came from the existing index.
  `sourceContentSkipReason` is used by ingest and by `buildFileChunkPoints`, and
  both now skip pointers. The one new import points to a file with no imports,
  so it can't create a cycle.

Nothing was posted or changed.
