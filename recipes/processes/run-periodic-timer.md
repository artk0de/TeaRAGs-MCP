---
when:
  - repeat a cleanup, a health check or a heartbeat every few seconds
  - sweep old entries in the background of a long-running server
  - a command prints its result but the process does not end
  - a cleanup loop goes on after the server was shut down
  - poll in the background until something changes
when_on_review:
  - the diff adds or changes a setInterval call
  - the diff adds a setTimeout callback that schedules the next setTimeout
  - the diff changes or removes the code that stops a repeating timer
what:
  Give a repeating timer an owner that clears it on every way out, and unref it
  when it must not keep the process alive; never start one without a stop
triggers:
  - "setInterval("
check: "clearInterval("
tags: [lifecycle, process]
paths:
  - "src/**"
---

# A repeating timer

```ts
const first = setTimeout(() => {
  sweep();
  interval = setInterval(sweep, intervalMs);
  interval.unref?.();
}, initialDelayMs);
first.unref?.();
return () => {
  controller.abort();
  clearTimeout(first);
  clearInterval(interval);
};
```

From `scheduleWorkingTreeChunkSweep` in
`src/core/domains/explore/working-tree/chunk-store.ts`.

- Background work (sweep, probe, idle check): `unref`, and return a stop that
  the owner calls when it closes. The stop also aborts a tick in progress.
- A heartbeat for the length of one task: clear it in `finally`, as
  `CompletionRunner#keptAlive` does. It needs no `unref`.
- A tick that starts a promise handles its rejection:
  `void evict().catch(() => undefined)`. No caller is there to see it.

## Why

The HTTP server left its cleanup timer running after shutdown (commit
8c5910548). A one-shot command shares this code with the server, and one timer
without `unref` keeps it from ending.

## Verify

With fake timers: call the stop, advance the clock, and expect no further tick.
