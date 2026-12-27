---
when:
  - remember something from one step of an enrichment run to a later one
  - the duration or the count of a run includes numbers of earlier runs
  - two index runs overlap and one reports the other's results
  - collect or count something during enrichment and print it when the run ends
  - two projects indexing at once see each other's counters in the enrichment
    summary
when_on_review:
  - the diff adds or changes a mutable field, counter, Map or Set on a class in
    the enrichment pipeline
  - the diff adds or changes a public method of EnrichmentCoordinator that reads
    or writes data of a run
  - the diff changes how an object of the enrichment pipeline is created, shared
    or reset between runs
what:
  Keep mutable run data in the RunState that
  EnrichmentCoordinator#createRunState allocates and reach it by the run handle,
  never as a coordinator field or through currentRun
tags: [enrichment, concurrency, run_state]
paths:
  - "src/core/domains/ingest/pipeline/enrichment/**"
---

# State of one enrichment run

- A counter belongs in `RunState`, or in a phase object `createRunState` builds
  for each run (`EnrichmentApplier`, `FilePhase`, `ChunkPhase`,
  `EnrichmentBackfiller`, `CompletionRunner`).
- A new entry point takes the `EnrichmentRunHandle` returned by `beginRun`:

```ts
setChunkTotal(handle: EnrichmentRunHandle, total: number): void {
  const run = this.runStates.get(handle);
  if (run) run.chunkTotal = total;
}
```

- Do not add a `reset()` that clears a long-lived object. Allocate a new one.
- `EnrichmentMarkerStore` and `EnrichmentRecovery` are shared on purpose: they
  hold no run data. Keep them that way.

Why: the server process lives for days and a second run may start before the
first one settles. A duration that was not reset reached 45.9 hours (commit
`08b1440a`), and shared fields let overlapping runs corrupt each other (commit
`5a851832`, bd tea-rags-mcp-39xca.3).

Verify: test two runs whose completions interleave, as in
`tests/core/domains/ingest/pipeline/enrichment/coordinator-run-handle.test.ts`.
