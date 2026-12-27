---
when:
  - show no value instead of zero for files where there was nothing to measure
  - an old number stays on a chunk after signals were recomputed
  - add a per-file or per-function metric that some files have no data for
  - a file with no commits is reported as healthy or brand new
  - compute a rate or an age for files and chunks that may have no commits at
    all
when_on_review:
  - the diff adds a field to a git or codegraph overlay type
  - the diff changes the overlay value of a file or chunk without observations
  - the diff adds or changes code that writes overlay keys to Qdrant points
what:
  Leave a value that was not measured out of the overlay and list its key in the
  provider's optionalOverlayKeys so that a rewrite deletes the old one; never
  store 0 or undefined for it
tags: [payload, enrichment, signal]
paths:
  - "src/core/domains/trajectory/**"
  - "src/core/domains/ingest/pipeline/enrichment/**"
---

# A signal without a value

`commitCount: 0` is a fact: the window was read and held no commit. A rate or an
age over no commits is not a fact, so it is left out.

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
tea-rags-mcp-9mwny). And 0 of 0 commits read as a healthy bug-fix rate and
passed `battleTested` (bd tea-rags-mcp-i6tkc).

Verify: enrich a point with the value, enrich again without it, read the
payload. See `stale-optional-overlay-keys.integration.test.ts`.
