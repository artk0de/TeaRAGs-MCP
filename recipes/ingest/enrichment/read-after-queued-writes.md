---
when:
  - read signals back in the same enrichment run that has just stored them
  - a run ends as degraded although every point turns out to be stamped a minute
    later
  - decide the final status of a run from what the database holds
  - verify at the end of enrichment that every chunk got its data
  - index reports chunks without signals, a minute later the same check finds
    none
when_on_review:
  - the diff adds or moves a countPoints or scroll call in the enrichment
    pipeline
  - the diff changes how the terminal status or the unenriched count of a run is
    computed
  - the diff adds a payload write with wait set to false whose result a later
    step of the run reads
what:
  Drain queued writes with EnrichmentMarkerStore#awaitQueuedPayloadWrites before
  the read and decide nothing when it answers timedOut
tags: [qdrant, enrichment, consistency]
paths:
  - "src/core/domains/ingest/pipeline/enrichment/**"
---

# Reading what a run just wrote

```ts
const barrier = await this.deps.markerStore.awaitQueuedPayloadWrites(
  physicalCollectionName,
);
const undrained = barrier?.kind === "timedOut";
```

1. Run the barrier, then the count or scroll. Count the points that HAVE the
   key: old versions still match "key is missing" after the queue is empty.
2. On `timedOut` skip the read. The marker steps then write `degraded` with
   `degradedReason: "barrier-timeout"`.
3. Outside enrichment call `awaitWriteBarrier` from
   `src/core/adapters/qdrant/write-barrier.ts`, which the store delegates to.

Why: enrichment writes are sent with `wait: false`. Qdrant acknowledges them
from its log and applies them later. A file marker reported 92 missing points
whose stamps were still queued behind 38 seconds of writes (bd
tea-rags-mcp-vnmj1). A `wait: true` answer alone proves nothing either: Qdrant
ends the wait after about 60 seconds with a successful `wait_timeout` status (bd
tea-rags-mcp-yf4je).

Verify: the Qdrant mock applies writes at once, so an ordinary test stays green
with the bug. Queue the writes the way
`completion-runner-terminal-scan-visibility.test.ts` does.
