---
when:
  - count the points that do not have some payload field yet
  - find what is left to process by the absence of a value
  - the number of unprocessed points stays above zero although all are done
  - backfill a new payload field onto every stored point that lacks it
  - backfill finished, yet thousands of chunks still come back as lacking the
    field
when_on_review:
  - the diff adds or changes a Qdrant filter with is_empty, or a must_not
    condition on a payload key that a later step fills
  - the diff adds a backfill that writes a payload key onto stored points
  - the diff adds or changes a count of points that are not processed yet
what:
  Decide by counting the points that HAVE the key; use is_empty or must_not only
  to pick candidates, then check the live payload of each before writing
tags: [qdrant, storage]
paths:
  - "src/core/adapters/qdrant/**"
  - "src/core/domains/ingest/**"
  - "src/core/domains/maintenance/**"
---

# Finding points without a key

After a mass `set_payload` the old version of each point stays in its segment
until the optimizer removes it. A condition on a MISSING value (`is_empty`, a
match under `must_not`) also admits those old versions. A condition on a PRESENT
value (`match`, `must_not is_empty`) does not.

First wait for queued writes with `awaitWriteBarrier`; inside enrichment use
`EnrichmentMarkerStore#awaitQueuedPayloadWrites`.

So count both presences and subtract:

- all points that have the base key;
- all points that have the base key and the new one.

A walk over candidates checks what it got before it writes, as
`backfillRelativePathExact`
(`src/core/adapters/qdrant/relative-path-exact-backfill.ts`) does:

```ts
for (const { id, payload } of page) {
  const path = payload.relativePath;
  if (typeof path !== "string" || path.length === 0) continue;
  if (payload[RELATIVE_PATH_EXACT_KEY] === path) continue; // false candidate
  // ...collect id for the write
}
```

Do not write to a false candidate "to be safe": the write leaves one more old
version and the next count is wrong again. Do not take `points_count` or
`payload_schema` counts as live numbers either; they include old versions.

## Why

Measured right after a backfill of 45 700 points: `is_empty` counted 29 104
missing where the true number was 0 (bd tea-rags-mcp-ejio7). A new test
collection does not show it, so a green integration test proves nothing here.
