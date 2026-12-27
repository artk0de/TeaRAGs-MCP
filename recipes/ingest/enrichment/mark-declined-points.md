---
when:
  - make a signal source skip some files, such as generated or very large ones
  - the same chunks are reported as not enriched on every run
  - change which files get history or graph signals
  - write no history or graph numbers for generated, vendored or oversized files
  - each incremental run re-enriches the same points that we ignore on purpose
when_on_review:
  - the diff adds or changes a condition that excludes files or chunks from a
    provider's signals
  - the diff changes shouldEnrich of a provider or a limit it reads, such as a
    line count
  - the diff adds a filter, continue or early return over the files or chunks of
    an enrichment batch
what:
  Decide in the provider's shouldEnrich and record the decline as skippedAs
  through enrichmentSkipReason and applySkipStamps; never skip a point silently
tags: [enrichment, payload, policy]
paths:
  - "src/core/domains/ingest/pipeline/enrichment/**"
  - "src/core/domains/trajectory/**/provider.ts"
---

# Declining a point

1. Put the rule in the provider's `shouldEnrich`.
2. At a new decision site ask `enrichmentSkipReason` (`enrichment/policy.ts`)
   and pass every fact it takes, the line count included.
3. Write the answer with `EnrichmentApplier#applySkipStamps`:

```ts
reason = enrichmentSkipReason(ctx.provider, rel, "file", { projectRoot: root });
if (reason !== null) stamps.push({ id: item.chunkId, skippedAs: reason });
// …
this.applier.applySkipStamps(physicalCollectionName, ctx.key, "file", stamps);
```

`enrichedAt` and `skippedAs` are two exclusive terminal states. A point with
neither is owed work: recovery picks it up again on every run. A point with both
is a contradiction, so the stamp replaces the whole `<provider>.<level>`
subtree.

Loosening the rule: old `skippedAs` stamps hide the points from recovery. Only
`--force-enrichments <provider>` clears them; an incremental run does not. Say
so in the commit.

Why: chunks the walk never visited carried `commitCount: 0`, which read as an
honest zero (bd tea-rags-mcp-2brzq); a raised size limit left `oversized` beside
fresh data (bd tea-rags-mcp-ckfof).

Verify: `terminal-state-invariant.test.ts` and `policy.test.ts` in
`tests/core/domains/ingest/pipeline/enrichment/`.
