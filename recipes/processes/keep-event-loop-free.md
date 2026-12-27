---
when:
  - compute something over all points or all files of a large project
  - a request fails with a reset connection right after a heavy calculation
  - a timeout fires although the server had answered in time
  - add a calculation that keeps the CPU busy for seconds to indexing or search
  - health checks fail only while one CPU core is fully busy
when_on_review:
  - the diff adds a synchronous loop over all points, files or graph edges
  - the diff adds a sort, percentile or graph algorithm over a whole collection
  - the diff moves a computation between a worker and the main process
what:
  Break a synchronous pass that can take seconds into groups with a setImmediate
  pause between them, or run it in a worker; async alone does not free the loop
tags: [performance, concurrency]
paths:
  - "src/core/domains/ingest/**"
  - "src/core/domains/trajectory/**"
  - "src/core/domains/explore/**"
  - "src/core/api/internal/**"
---

# A long computation in the main process

Timers, sockets and heartbeats of the process wait while synchronous code runs.
An `async` function around it changes nothing, and awaiting a promise that is
already settled does not let them run either.

```ts
for (const group of plan.groups) {
  for (const relPath of group) await processLine(/* ... */);
  plan.endGroup();
  await new Promise<void>((resolve) => setImmediate(resolve));
}
```

From `visitInPlanOrder` in
`src/core/domains/trajectory/codegraph/symbols/graph-finalizer.ts`.

- Work that can be sent as plain data goes to a pool on `WorkerDispatchPool`
  (`src/core/domains/ingest/pipeline/infra/worker-dispatch/`).
- A pause lets other code run. Do not read shared state before it and trust it
  after it.
- Do not raise the timeout that fired. It measured this process, not the server.

## Why

Percentiles over 148,000 points blocked the loop for more than 5 s. Qdrant
closed the idle connection, the process did not see it, and the next request
ended the index run (commit febe7b0b1). A blocked loop also failed a health
check that the server had answered in 0.09 s (bd tea-rags-mcp-z6uc), and delayed
the time limit of a git call (commit 628900130).

## Verify

Start a 50 ms interval beside the pass on a large input and look at the longest
gap between its ticks.
