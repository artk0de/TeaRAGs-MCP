---
when:
  - add a timeout to a network request
  - stop waiting for a slow operation once a time budget is spent
  - every command waits seconds for a host that sends no answer
  - the process dies with an unhandled rejection after a wait had timed out
  - calls nobody waits for any more keep the server busy
when_on_review:
  - the diff adds, changes or removes a timeout on a request or a child process
  - the diff adds or changes a Promise.race or an AbortSignal
  - the diff makes a caller stop waiting for an operation after a time budget
what:
  Cancel your own request with an AbortSignal; for work others still use,
  Promise.race it with a timer cleared in finally and handle its late rejection
tags: [lifecycle, performance, error_handling]
paths:
  - "src/core/adapters/**"
  - "src/core/api/internal/**"
  - "src/core/domains/explore/**"
  - "src/core/domains/trajectory/codegraph/residual/**"
  - "src/bootstrap/**"
  - "src/cli/**"
---

# A wait with a deadline

First decide what happens to the work when the time is up.

**Nobody needs it any more: cancel it.** Join the caller's signal, if there is
one:

```ts
const timeout = AbortSignal.timeout(this.resolveTimeoutMs);
await this.fetchFn(url, {
  signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
});
```

From `src/core/adapters/kev/kev-residual-provider.ts`. Tell the two aborts apart
(`timeout.aborted`) and throw a typed error for each. A child process gets the
`timeout` option of `execFile`, not a timer of yours, which fires late when the
event loop is blocked.

**Its result is still useful (it fills a cache): leave it running.**

```ts
const answered = pending.then((info) => info !== undefined).catch(() => false);
try {
  return await Promise.race([answered, budget]);
} finally {
  clearTimeout(timer);
}
```

From `src/bootstrap/embedding-parameters.ts`, where `budget` resolves from
`timer`. Attach the `catch` before the race: a rejection after the deadline has
no other listener. If the late result holds a resource, close it, as
`void acquisition.then(closeKeepAliveSocket, () => undefined)` in
`src/bootstrap/factory.ts` does. Say in a comment that the work goes on.

The caller owns the budget: only it knows what the wait costs.

## Why

Startup waited 5 s for a silent host on every command (commit a025c7b27).
Requests of a killed client kept running in the shared graph daemon, ahead of
the next session's work (commit 3b859e7d7). A rejection nobody listened to ended
the index worker with exit code 1 (commit 3ad2f5d40).

## Verify

Test with work that never settles and with work that rejects after the deadline.
