---
when:
  - add a named filter such as risky or legacy code
  - a filter cuts at the same hard-coded number in every project
  - restrict search to the top quarter of files by some metric
  - change which files an existing ready-made filter such as legacy or risky
    code lets through
  - my new filter preset matches nothing on small projects and everything on
    large ones
when_on_review:
  - the diff adds a FilterPresetDef or a condition to an existing one
  - the diff changes a threshold, percentile or fallback of a filter preset
  - the diff removes a percentile from the labels or percentilesToCompute
what:
  Write the threshold as percentile plus fallback on a raw signal and declare
  that percentile on the signal's descriptor
tags: [filter, stats, signal]
paths:
  - "src/core/domains/trajectory/**"
---

# A threshold in a filter preset

```ts
export const freshLegacyEditsFilterPreset: FilterPresetDef = {
  name: "freshLegacyEdits",
  description: "Old files with recent chunk edits",
  requires: ["git"],
  conditions: [
    {
      signal: "git.file.ageDays",
      op: "gte",
      value: { percentile: "p75", fallback: 60 },
    },
    { signal: "git.chunk.ageDays", op: "lte", value: 7 },
  ],
};
```

The preset compiles into a Qdrant filter that runs before any ranking. Hence:

- Name raw payload keys. `churn` or `recency` exist only at rerank time.
- Every `pN` must be in the descriptor's `labels` or `percentilesToCompute`. The
  lazy recompute that helps labels runs inside the reranker and never here.
- `fallback` is for an index without stats, not a tuning knob.
- The number comes from `perSignal`: all code languages, source scope. The bands
  in `get_index_metrics` are per language, so do not compare the two.
- `occur: "should"` means at least one of the marked conditions.
  `compileFilterPreset` nests them inside `must`; by hand, a `should` beside
  `must` filters nothing.

Why: `bugFixRate` once had p25 = 0, which turned "low bug-fix rate" into
"exactly zero" in `battleTested`.

Verify: `tests/core/domains/trajectory/filter-presets/`, one case with stats and
one without.
