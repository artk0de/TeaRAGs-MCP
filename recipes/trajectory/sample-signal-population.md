---
when:
  - add percentile labels to a numeric value stored on every chunk
  - thresholds are skewed by files that have many chunks
  - a method metric is graded against imports and constant blocks
  - add low, typical and high stats for a new per-file or per-function number
  - test functions show a metric as a bare number without low or high label
when_on_review:
  - the diff adds stats labels or percentiles to a payload signal descriptor
  - the diff changes dedupeByFile or chunkTypeFilter of a signal
what:
  Declare stats.dedupeByFile on a file-level signal and stats.chunkTypeFilter on
  a method-level one, because percentiles run over chunks
tags: [signal, stats]
paths:
  - "src/core/domains/trajectory/**"
---

# Which points a percentile counts

```ts
import { CALLABLE_CHUNK_TYPES } from "../../../contracts/types/chunker.js";

// git.file.*: one vote per file
stats: {
  labels: { p25: "low", p50: "typical", p75: "high", p95: "extreme" },
  dedupeByFile: true,
},
// git.chunk.*: functions and tests only
stats: {
  labels: { p50: "healthy", p75: "concerning", p95: "critical" },
  chunkTypeFilter: CALLABLE_CHUNK_TYPES,
},
```

Without the first flag a 51-chunk file votes 51 times. Without the second,
`block` chunks outnumber functions. Neither raises an error: the threshold moves
and the label looks plausible.

Naming one chunk type, `"function"`, also removes the test-scope bucket: tests
then keep a bare number. Use the constant when both scopes need a label.

The same `stats` block needs two more answers for a new signal:

- a rate or a share: `confidence`, with the signal that counts observations;
- a measured 0: `zeroIsValidObservation`, or the sampler drops it.

The same percentiles feed filter presets and the bounds of the reranker, so a
wrong population changes the ranking, not only the words.

Why: seventeen signals lacked the flag while a document said they had it. The
p95 of `codegraph.file.fanOut` read 33 instead of 10. An earlier case is
tea-rags-mcp-wlb5.

Verify: `tests/core/domains/trajectory/file-scope-stats-dedupe.test.ts` covers
the file level. For a chunk signal compare the p50 before and after.
