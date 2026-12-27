---
when:
  - add a step to an index run that may work for minutes before it writes
    anything
  - status says the run is stalled while it is still computing
  - wait for a slow external process during enrichment
  - a big repository run is flagged as stalled while only crunching in memory
  - add a slow final analysis to enrichment that writes nothing until the end
when_on_review:
  - the diff adds an awaited step to the completion or finalize sequence of an
    enrichment run
  - the diff adds a provider finalize, a child process or a whole-repository
    computation that returns its result only at the end
  - the diff changes or removes a heartbeat, onApply or keepalive call of an
    enrichment run
what:
  Keep the run's heartbeat going during a silent step, as
  CompletionRunner#keptAlive does; the applier's onApply covers only steps that
  write
tags: [enrichment, liveness, status]
paths:
  - "src/core/domains/ingest/pipeline/enrichment/**"
---

# A step that is silent for long

`_run.lastProgressAt` tells status and other processes that the run is alive.
Two things refresh it, both throttled by `EnrichmentCoordinator#maybeHeartbeat`:

- every apply through `EnrichmentApplier` (`onApply`). A step that writes
  through the applier needs nothing more;
- `CompletionRunner#keptAlive`, for work that writes nothing while it runs:

```ts
const timer = setInterval(() => {
  keepalive(physicalCollectionName);
}, FINALIZE_KEEPALIVE_INTERVAL_MS);
try {
  return await work();
} finally {
  clearInterval(timer);
}
```

Wrap the new step in `keptAlive`. Do not write the marker yourself: a finished
run would overwrite the live run's id.

Why: the heartbeat was missing three times, each time from another phase: during
streaming, during the tail after embedding, and during the git chunk walk
(commits `5c3e4284`, `97f38057`, `9be74018`). It then moved to the applier for
all of them (`db88bb1e`). A finalize that applies nothing for minutes needed its
own.

Verify: use fake timers and assert `heartbeat` calls while the step is pending.
