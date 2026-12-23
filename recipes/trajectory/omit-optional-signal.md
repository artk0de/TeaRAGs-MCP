---
when:
  - leave a value out of a signal overlay because there is no data for it
  - an old number stays on a chunk after signals were recomputed
  - make a field of the per-file or per-chunk signals optional
  - make a git metric disappear from chunks where it no longer applies
  - old task ids stay on a point after a recompute should have cleared them
what:
  List a key an overlay may leave out in the provider's optionalOverlayKeys so
  that a rewrite deletes it; omitting or setting undefined keeps the old value
tags: [payload, enrichment, signal]
strength: must
paths:
  - "src/core/domains/trajectory/**"
  - "src/core/domains/ingest/pipeline/enrichment/**"
---

# A signal without a value

Git derives the list from the overlay type, so a forgotten field does not
compile (`src/core/domains/trajectory/git/types.ts`):

```ts
const FILE_OPTIONAL_OVERLAY_KEYS: Record<
  OptionalOverlayKey<GitFileSignals>,
  true
> = {
  lastModifiedAt: true,
  ageDays: true,
  bugFixRate: true,
};
```

1. Make the field optional in the overlay type and add it to that record.
2. Expose the keys as `optionalOverlayKeys` on the provider, per level.
3. A new overlay writer must run its operations through
   `OmittedOverlayKeyCollector` and delete what the overlay left out.
   `EnrichmentApplier` and the backfiller do.

Before codegraph declares such keys, teach `CodegraphPayloadHealer` to delete
them: it writes without the collector.

Why: a scoped payload write merges. A key the new overlay does not name keeps
the value of an earlier run, and `undefined` never reaches the wire. 286 chunks
carried `lastModifiedAt: 0` beside an age of 13 to 37 days (bd
tea-rags-mcp-9mwny).

Verify: enrich a point with the value, enrich again without it, read the
payload. See `stale-optional-overlay-keys.integration.test.ts`.
