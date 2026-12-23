---
when:
  - write to the vector database and read the result right after
  - make sure points or payload are saved before the next step starts
  - a read after a write returns old data on a large collection
  - bulk update points, then verify them at once before flipping a done flag
  - the upsert resolved after a minute, but the points are missing on scroll
what:
  Before reading what you just wrote to Qdrant, check the status of the waited
  write and wait out wait_timeout through awaitWriteBarrier; a resolved promise
  does not prove that the write is applied
triggers:
  - "wait: true"
check: "UpdateStatus"
tags: [qdrant, storage]
strength: must
paths:
  - "src/core/adapters/qdrant/**"
  - "src/core/domains/ingest/**"
---

# Confirming a waited write

Qdrant ends a `wait: true` request after about 60 seconds with a successful
answer whose status is `wait_timeout`. The update is queued, not applied.

In the adapter, read the status out of the answer:

```ts
import { foldUpdateStatus } from "./write-barrier.js";

if (foldUpdateStatus(result) === "wait_timeout") {
  await this.onUnconfirmedIndex(collectionName, fieldName);
}
```

Outside it, ask the port, as `indexing-marker.ts` does:

```ts
if (status !== "wait_timeout") return true;
return (await qdrant.awaitWriteBarrier(collectionName)).kind === "drained";
```

- The status of plain upserts and deletes is not returned. After a series of
  them call `awaitWriteBarrier` once, before the first read that depends on
  them.
- `awaitWriteBarrier` is the only loop that waits for the queue. Do not write a
  second one.
- It never throws. `timedOut` and `failed` both mean "not confirmed", and the
  caller decides what follows: log it, count it or fail the step. Do not go on
  as if the data were there.

## Why

The status was not read anywhere. On a large collection the enrichment checks
ran against an undrained queue and reported points as missing (bd
tea-rags-mcp-yf4je, then the remaining writes in tea-rags-mcp-wjyaf). Mocks
always answer `completed`, so tests stayed green.

## Verify

Give the mock a `wait_timeout` answer, as in
`tests/core/adapters/qdrant/waited-writes.test.ts`.
