---
when:
  - rebuild or repair call graph data outside a normal index run
  - the worker reports that no daemon is available for the collection
  - add a repair or recovery pass before the run begins
  - add a maintenance command that parses files in workers and writes graph data
  - a recovery step gets connection refused from the graph process only on CI
when_on_review:
  - the diff adds or moves a call of runChunkBatch, runFileSignalsRecovery or
    runFinalize
  - the diff adds a pass that runs before beginRun or without it, such as
    recovery, repair or collection completion
  - the diff adds, moves or removes a daemonGuard.begin call or the release it
    returns
what:
  Hold daemonGuard.begin for the whole span of a worker dispatch that runs
  outside a run and release it in finally; a worker can only connect to a
  daemon, not start one
tags: [codegraph, worker, lifecycle]
paths:
  - "src/core/domains/ingest/pipeline/enrichment/**"
---

# Codegraph work outside a run

```ts
// begin never rejects per the guard contract; the catch keeps a stray
// rejection from going unhandled.
const release = await this.daemonGuard
  .begin(physicalCollectionName)
  .catch(() => NOOP_RELEASE);
try {
  // dispatch to the executor
} finally {
  await release().catch(() => undefined);
}
```

- `beginRun` takes the guard for a normal run. Recovery, `runRepairPass` and
  `runCollectionCompletion` work before or without `beginRun`, so each holds its
  own.
- Take it lazily when the pass may find nothing to do, once per pass.
- Pass the physical collection name.

Why: the same gap opened three times. The daemon exited between batches (commit
`fbc2aeb8`), recovery failed on a dead daemon (bd tea-rags-mcp-bytb6), and
`--force-enrichments codegraph` failed on a project whose graph had just been
enabled (bd tea-rags-mcp-as1zl). A daemon left over from an earlier run hides
the bug on a developer machine.

Verify: assert that `begin` precedes the dispatch and that release follows a
throw, as `repair-pass-daemon-guard.test.ts` does.
