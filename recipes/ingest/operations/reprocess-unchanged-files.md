---
when:
  - index files again although their content did not change
  - a rule outside the file decides how it is chunked, and that rule moved
  - repair files whose chunks are missing
  - force previously failed files through indexing again although nobody touched
    them
  - a file whose chunks got lost never comes back because its hash matches
what:
  Mark the paths stale with ParallelFileSynchronizer#invalidateEntries before
  change detection, never carry them in a separate list
tags: [incremental, snapshot, reindex]
strength: must
paths:
  - "src/core/domains/ingest/operations/**"
  - "src/core/domains/ingest/sync/**"
---

# Forcing files into an incremental run

```ts
const marked = await ctx.synchronizer.invalidateEntries(flipped);
pipelineLog.reindexPhase("DECLARED_TEST_FILES_FLIPPED", {
  files: flipped.length,
  marked,
});
```

1. Compute the paths, relative to the project root.
2. Call `invalidateEntries` before `detectChanges` and before any point is
   deleted.
3. Do nothing else. The files come out as modified and take the ordinary path:
   delete, chunk, embed, store, enrich.

Order: `ReindexPipeline#repairIndexHoles` stays the first snapshot writer of a
run. It compares the snapshot with stats of the previous run, and an earlier
write turns its verdict into "no holes".

Why: the mark is saved to disk, so a run that dies halfway leaves the rest stale
and the next run finishes it. A list in memory loses them after their points are
gone. Zeroing the hash alone does nothing, because the fast path compares
`mtime` first; the method resets both. Scoped force (bd tea-rags-mcp-j4oww),
hole repair (bd tea-rags-mcp-idmy0) and declared test files (bd
tea-rags-mcp-52wk3.10) all use it.

Quarantined paths are the one exception: their store on disk is the list.

Verify: kill the run in the test after the deletion and assert that the next one
picks the files up. See `scoped-force-rechunk.test.ts`.
