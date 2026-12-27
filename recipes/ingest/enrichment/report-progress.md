---
when:
  - show how far an index run has got
  - the progress bar jumps, passes 100 percent or shows zero of zero
  - add a progress bar for a new indexing phase
  - show how far enrichment has got while updating only a few files
  - progress goes far above 100 percent and then resets during chunk enrichment
when_on_review:
  - the diff adds or changes a progress callback call, or the applied, total or
    totalFinal value passed to it
  - the diff changes a counter that progress is computed from, such as
    grandFileCount, chunkTotal or chunksQueued
  - the diff adds an indexing or enrichment phase that has its own progress bar
what:
  Report a cumulative value against the total this run will really process, both
  in one unit (files for file level, chunks for chunk level)
tags: [progress, enrichment]
paths:
  - "src/core/domains/ingest/**"
---

# Progress numbers

`EnrichmentCoordinator#emitProgress` is the pattern:

```ts
const total = isFile
  ? run.grandFileCount
  : Math.max(run.chunkTotal, run.chunkTotalAccumulated);
```

- File level counts distinct files. The total is the run's work set, not the
  scan: an incremental run touches a small part of the project.
- Chunk level counts chunks. The total is `chunksQueued`, the same one embedding
  uses. Not `chunksCreated`: quarantined chunks make the two differ.
- Values are cumulative. The receiver sets them and does not add them up.
- Keep one counter per provider and level. A shared scalar mixes units.
- Set `totalFinal: false` while the total is unknown, and for a provider that
  applies nothing until its graph is complete.

Why: this was fixed at least six times (`5a65f7e7`, `641bc40a`, `ca7a1896`,
`ac259942`, `6c3f479a`, `3b9bfced`). The last one showed 2,458 of 25,531 files
for a delta of 4,574, so an ordinary incremental run looked like a full rebuild
(bd tea-rags-mcp-d0aqv).

Verify: test an incremental run whose delta is smaller than the scan, and a run
with a quarantined chunk.
