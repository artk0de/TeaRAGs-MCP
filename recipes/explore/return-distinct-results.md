---
when:
  - a ranked list has fewer rows than the requested limit
  - a few big files take every place in the top ten
  - return one row per file or per class instead of per chunk
  - the first rows of a list per file change when a higher limit is requested
  - every class should show up at most once and the page still be full
when_on_review:
  - the diff adds or changes a step that keeps one result per file, class or
    other payload key
  - the diff adds or changes a groupBy value, or the size of the candidate fetch
    of a grouped ranking
  - the diff moves a slice to limit before or after a grouping or deduplication
    step
what:
  Size the candidate pool in distinct groups and collapse with groupByTop before
  slicing to limit, never drop duplicates after the slice
tags: [search, rerank]
paths:
  - "src/core/domains/explore/**"
---

# One row per file or symbol

```ts
// RankModule#rankChunks
return (groupBy ? groupByTop(reranked, groupBy) : reranked).slice(0, limit);
```

Pass `groupBy` (a payload key such as `relativePath`) down to `RankModule`. It
does both halves:

1. `scrollDistinctGroups` widens each ordered scroll until it holds enough
   distinct groups, or the source runs out.
2. `groupByTop` keeps the best chunk per group, then `limit` counts groups.

`groupByTop` compares the raw value. For one row per method fold `#partN` with
`splitFragmentBase` first, or each part counts as its own group.

A larger overfetch factor does not replace step 1. Chunks of one file, and parts
of one method, share their score and sit side by side in the order, so any fixed
window can hold a handful of groups.

Why: `rank_chunks` with `level: "file"` and limit 10 returned 5 rows, then 4
(tea-rags-mcp-xiogj); the same shape had flooded method ranking before (s9vgb).
Results also changed with `limit`, which is the quickest symptom to look for.

Verify: a fixture where every file holds many equal chunks, as in
`tests/core/domains/explore/strategies/scroll-rank.test.ts`; limits 14 and 30
must agree on the first 14 rows.
