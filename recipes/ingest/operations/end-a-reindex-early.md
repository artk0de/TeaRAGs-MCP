---
when:
  - add a shortcut to the incremental run when there is little to do
  - after a run that only removed files, they still show up in project-wide
    results
  - give a run in which files were only deleted a faster path
  - skip the rest of indexing when nothing has changed since last time
  - status stays indexing forever after a run that had nothing to do
when_on_review:
  - the diff adds or changes a return in ReindexPipeline#reindexChanges or in a
    leg it calls
  - the diff adds a condition that skips the chunk or the enrichment steps of an
    incremental run
  - the diff adds, moves or removes a call that writes the completion marker,
    the snapshot or the registry entry in ingest operations
what:
  Before returning, run completeCollectionUnlessFinalized and then sealRun; a
  run without changed files still owes both
tags: [incremental, reindex, lifecycle]
paths:
  - "src/core/domains/ingest/operations/**"
---

# An early return in the reindex

`ReindexPipeline#finalizeNoChangesRun` is the pattern:

```ts
const finalized = await this.finalizeRepairedRun(
  ctx,
  stats,
  repaired,
  deferredChunkHandoff,
  staleDerived,
);
await this.completeCollectionUnlessFinalized(ctx, finalized);
await this.sealRun(this.reindexSealSpec(ctx, { snapshot: false }));
```

- `finalizeRepairedRun`: a repair on this run needs its finalize even when no
  file changed.
- `completeCollectionUnlessFinalized`: work that depends on HEAD or on
  deletions, such as the co-change graph. Only an enrichment run triggers it
  otherwise.
- `sealRun`: completion marker, snapshot, registry entry, in that order. Never
  write them by hand. A full index passes `promote`, so the alias moves before
  the marker.
- `snapshot: true` when the file list moved.
- Signal failure by throwing, not by a returned status.

Do not return early while quarantined paths wait for a retry.

Why: a committed `git rm` took the deletion-only return and left the deleted
file's pairs in the co-change graph (bd tea-rags-mcp-l1ot.2). Runs without
changes left the registry entry stale (bd tea-rags-mcp-zf3x0).

Verify: add a case for the new path to
`tests/core/domains/ingest/operations/collection-completion-paths.test.ts`.
