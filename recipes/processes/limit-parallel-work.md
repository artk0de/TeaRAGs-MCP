---
when:
  - run many async operations without starting all of them at once
  - cap how many requests are in flight
  - process a long list in parallel with an upper bound
  - fetch hundreds of items but only a handful at once
  - Promise.all over thousands of files fails with EMFILE, too many open files
what:
  Bound concurrency with Semaphore from primitives/concurrency, never a
  hand-written queue or counter
tags: [concurrency, performance]
strength: should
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
