---
when:
  - a signal in the results shows a bare number and no word next to it
  - test files get a severity label computed from production code
  - change which word, such as low or extreme, a metric value in the results
    gets
  - label metric values for a language that has very few files in the project
  - a config file is marked extreme churn by thresholds taken from source code
when_on_review:
  - the diff changes how Reranker picks the statistics or percentiles behind a
    label, such as scopedStatsFor
  - the diff adds or changes a branch for a point whose language, test scope or
    signal has no statistics
what:
  Leave the bare number when the point's own language and scope have no stats,
  never fall back to global or source-scope percentiles
tags: [signal, stats, rerank]
paths:
  - "src/core/domains/explore/**"
---

# A label with no matching population

```ts
// Reranker#scopedStatsFor
const signalStats = scope === "test" ? scopedStats.test : scopedStats.source;
return signalStats?.percentiles ? signalStats : undefined;
```

A label compares a value with the population it belongs to. If that population
was never sampled, the number stays bare. This is an answer, not a bug to patch.

Stats are absent when:

- the point has no `language`, or the language is below the share and sample
  minimum of `computeCollectionStats`;
- the point is a test and the signal has one `chunkTypeFilter` value or
  `sourceScopeOnly`;
- the unit is under the signal's `supportFloor`.

To get a label, change what is sampled in the payload signal descriptor.

Why: a cross-scope fallback graded test chunks on the source ladder. Tests are
longer, so most landed in the top band, under a name `get_index_metrics` did not
even list (tea-rags-mcp-ouf2b). A test had asserted that fallback, so the suite
was green.

Verify: `tests/core/domains/explore/reranker.test.ts` with stats that hold only
a `source` bucket and a test chunk; expect a number.
