---
when:
  - show severity labels in an answer that carries no code
  - trim the metadata returned with each search hit
  - a stored number arrives as an object with value and label
  - attach low or high wording to the git numbers returned with each hit
  - asked for one field in the output, got an object instead of the number
when_on_review:
  - the diff changes code that builds or trims the payload of a returned hit,
    such as applyMetaOnly or filterMetaOnly
  - the diff adds or changes a read or write of rankingOverlay outside the
    reranker
  - the diff moves a payload trimming step before or after the rerank call
what:
  Carry labels on rankingOverlay beside the payload and return payload values
  raw, never merge the overlay into git or codegraph fields
tags: [search, payload, rerank]
paths:
  - "src/core/domains/explore/**"
  - "src/core/api/internal/ops/**"
---

# Labels on a hit

```ts
// BaseExploreStrategy#applyMetaOnly
const metaResults = filterMetaOnly(
  results,
  this.payloadSignals,
  this.essentialKeys,
);
return metaResults.map((meta, i) => {
  const { id, score, rankingOverlay } = results[i];
  return rankingOverlay
    ? { id, score, payload: meta, rankingOverlay }
    : { id, score, payload: meta };
});
```

Payload steps select fields; none of them writes one. The overlay is keyed by a
bare field name and one preset may cover several trajectories, so a merge has no
way to know where a key belongs. It also turns `git.file.commitCount` into an
object at a path that filters and `fields` read as a number.

Why: the merge put `imports` and `fanIn` under `git` (tea-rags-mcp-rtjrn), and
find_symbol had its own variant of the metaOnly shape before that (n9w8).

Shape the payload last. Ranking and labels need `language`, `chunkType` and the
chunk-level signals, so stripping before `rerank` changes the order silently.

Verify: `tests/core/domains/explore/post-process.test.ts`, and that the hit
still has `rankingOverlay`.
