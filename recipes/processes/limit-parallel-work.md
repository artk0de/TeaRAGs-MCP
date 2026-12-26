---
when:
  - run many async operations without starting all of them at once
  - cap how many requests are in flight
  - speed up a task that handles hundreds of files or requests one after another
  - one call on a long list starts so many processes that the machine hangs
  - a run over thousands of files fails with EMFILE, too many open files
when_on_review:
  - the diff starts an async call for every item of a list with Promise.all
  - the diff adds or changes a limit on how many async operations run at once
  - the diff sets the size of a worker, process or connection pool
what:
  Bound concurrency with Semaphore from primitives/concurrency, never a
  hand-written queue or counter
tags: [concurrency, performance]
paths:
  - "src/core/**"
---

# Bounding parallel work

```ts
import { Semaphore } from "../../primitives/concurrency/index.js";

const slots = new Semaphore(ADDRESS_CONCURRENCY);
await Promise.all(
  items.map(async (item) => {
    const release = await slots.acquire();
    try {
      return await work(item);
    } finally {
      release();
    }
  }),
);
```

Release in `finally`, or one failure takes the slot forever. Name the limit as a
constant with the reason for its value.

Example: `src/core/domains/explore/symbol-batch.ts`.

- One list and one function inside the ingest domain:
  `parallelLimit(items, fn, concurrency)` from
  `src/core/domains/ingest/pipeline/infra/parallel.ts`. It keeps the order of
  the input. It also replaces a loop that awaits independent items one by one.
- The width of a pool that waits for processes or the network:
  `defaultIoBoundPoolSize(cpuCount)` from `primitives/concurrency`, the number
  of cores minus one, at most 10. The 10 is measured on parallel `git blame` (bd
  tea-rags-mcp-dog1v); raise it only with a new measurement.
- One `Semaphore` for all callers that share a server. A limit created per call
  or per group multiplies.
- `Promise.all` alone is fine for a small list whose size the code itself fixes.
