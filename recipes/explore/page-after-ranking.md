---
when:
  - add a new kind of search with limit and offset
  - page two of a reranked search repeats or skips results
  - let callers of an existing search skip the first results
  - page two starts with items that score higher than some on page one
  - a new search kind must return results 21 to 40 under any ranking
when_on_review:
  - the diff adds a class that extends BaseExploreStrategy
  - the diff adds or changes a use of offset or limit in executeExplore,
    applyDefaults or postProcess of a search strategy
what:
  Slice offset and limit in postProcess after reranking, never send offset to
  Qdrant from a search strategy
tags: [search, pagination]
paths:
  - "src/core/domains/explore/strategies/**"
---

# Paging a ranked search

`BaseExploreStrategy` already does it; implement only `executeExplore`:

```ts
// applyDefaults: one inflated fetch
const fetchLimit = Math.max(
  20,
  (requestedLimit + effectiveOffset) * multiplier,
);
// postProcess, after reranker.rerank(...)
if (effectiveOffset > 0) filtered = filtered.slice(effectiveOffset);
filtered = filtered.slice(0, requestedLimit);
```

Qdrant pages its own order, which is not the reranked one, so an offset sent
there makes page 2 meaningless. A strategy that does both skips twice.

`postProcess` gets the ORIGINAL context, not the one `applyDefaults` returned.
`ctx.limit` is the fetch size inside `executeExplore` and the caller's page size
inside `postProcess`; a default added in `applyDefaults` must be derived again.
Honour a positive limit exactly: `Math.max(limit, 5)` once returned five results
for limit 1 (tea-rags-mcp-9mwny).

Verify: `tests/core/domains/explore/strategies/base.test.ts`; in a new strategy
test assert that pages 1 and 2 together equal one double-sized page.
