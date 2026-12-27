## Review: `feature` against `main`

One major issue to fix before merging. The change adds a `STORED_BATCHES` line
to the pipeline log, with a new test file.

### Major

**`src/core/domains/ingest/pipeline/enrichment/coordinator.ts:1753`**: The
comment says a recompute prints no `STORED_BATCHES` line, but
`recomputeEnrichments` feeds its stored chunks through `onChunksStored` (line
1115), which now counts every batch. A recompute with stored chunks therefore
logs a line whose batch sizes come from the recompute's own slicing, so it reads
as information about how embedding delivered chunks when no embedding ran. Count
batches only on the live indexing path (for example, have both callers share a
private dispatch method and increment the two counters only in public
`onChunksStored`), and add a recompute case to
`coordinator-stored-batches.test.ts` asserting no line.

🤖 tea-rags mr-review agent

### Naming

Not assessed: this checkout's code graph was still building.

conforming: n/a; novel: n/a

### Other observations

- `coordinator.ts` has a history of frequent bug fixes. The new test covers two
  interleaved runs and a run with no chunks, but not the recompute path above.
- I found no similar code elsewhere in `src/` that needs the same edit, and the
  documentation search turned up nothing the change contradicts apart from its
  own comment.

### Coverage limits

- **Tests not run:** `vitest` isn't installed in this checkout, so I haven't
  confirmed that the new tests pass. The finding above comes from reading the
  code.
- **Not assessed:** incomplete changes, cohesion, architecture, dependency norms
  and stale doc references also needed the code graph. The project recipe check
  ran and matched nothing.
- **Callers and cycles:** these came from the existing index, which differs from
  this checkout in 51 files. No import cycles were reported in the enrichment
  folder, and the production change adds no imports.
- **Ownership style check:** not triggered for this file.

Nothing was posted.
