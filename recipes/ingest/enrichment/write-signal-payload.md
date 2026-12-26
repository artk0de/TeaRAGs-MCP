---
when:
  - store computed values on chunks that are already in the index
  - after a second pass the numbers of the first pass are gone from the points
  - write results for a whole file onto every chunk of that file
  - save a new per-function metric from a provider onto existing points
  - some chunks stay without signals after a failed write, yet the run reports
    success
when_on_review:
  - the diff adds or changes a setPayload or batchSetPayload call in the
    enrichment pipeline
  - the diff changes the key or the shape of the payload object that is written
    onto stored points
  - the diff changes how the result of a payload write or a failed batch is
    handled
what:
  Write bare inner keys under a scoped `key` of `<provider>.<level>` through
  batchSetPayloadWithRetry and handle its `false`, never as a write at the
  payload root
triggers:
  - regex: 'batchSetPayload\(\w+,'
check: "batchSetPayloadWithRetry("
tags: [payload, enrichment, qdrant]
paths:
  - "src/core/domains/ingest/pipeline/enrichment/**"
---

# Writing signals onto stored points

```ts
const operations = [
  { payload: { skippedAs }, points, key: `${providerKey}.${level}` },
];
const ok = await batchSetPayloadWithRetry(
  this.qdrant,
  collectionName,
  operations,
  this.retryOptions,
);
```

`level` is `file` or `chunk`. The helper lives in
`src/core/domains/ingest/pipeline/enrichment/batch-write.ts`.

- `key` makes Qdrant assign at that path and keep the siblings. The payload
  holds `{ fanIn, fanOut }`, not `{ codegraph: { … } }`.
- `false` means the batch never landed. Route its points to the missed-file
  backfill or leave them unstamped; do not count them as written.
- Prefer a method of `EnrichmentApplier` over a new writer.

Why: file and chunk signals share the same physical points. A root write by the
backfiller erased the sibling level while the run reported success (commit
`ee4de7b8`). A swallowed write error left about 150 chunks without a terminal
stamp until the next reindex (bd tea-rags-mcp-1s44).

Verify: `payload-isolation.test.ts` and `batch-write.test.ts` in
`tests/core/domains/ingest/pipeline/enrichment/`.
