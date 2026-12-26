---
when:
  - cache the result of a slow async computation
  - many parallel callers need the same slow result or the same service started
  - memory grows because the same heavy command runs several times at once
  - keep concurrent tool calls from recomputing the same project-wide list
  - a failed or outdated result is served from memory until the server restarts
when_on_review:
  - the diff stores the result of an async call in a field or a Map for reuse
  - the diff changes the key, the limit or the clearing of an in-memory cache
  - the diff adds a client or service that is started on first use and then kept
what:
  Store the promise before the first await, drop it when it rejects, and key it
  by what makes it stale; never store only the finished value
tags: [concurrency, performance]
paths:
  - "src/core/**"
---

# Sharing one expensive load

From `getRunDiscovery` in `src/core/domains/trajectory/git/provider.ts`:

```ts
if (
  this.fileDiscovery?.root === root &&
  this.fileDiscovery.headSha === headSha
) {
  return this.fileDiscovery.data;
}
const data = buildFileSignalDiscovery(/* ... */); // not awaited
this.fileDiscovery = { root, headSha, data };
data.catch(() => {
  if (this.fileDiscovery?.data === data) this.fileDiscovery = null;
});
return data;
```

- No `await` between the check and the assignment. Each caller that arrives in
  that gap starts its own load.
- Clear a failed load, or one short failure stays until the process ends.
  Compare before you clear: a newer load may already be there.
- Release the value when the run ends.

For reads of the graph database use `StampKeyedReadCache` from
`primitives/collections`: it does the above, keeps one write stamp per database
and limits the number of entries. Every caller gets the same object, so freeze
it with `deepFreeze`.

A cache in a long-lived process needs an upper bound. When entries differ much
in size use `ByteBoundedLru` from the same place, not a number of entries.

## Why

The result was stored after a git command that ran for minutes. Dozens of
batches found an empty cache and each started a full history walk of about 1 GB;
the worker ran out of memory (bd tea-rags-mcp-cga5y). In a neighbouring cache a
failed load stayed and broke the rest of the run (`dedc32998`).

## Verify

Call twice without waiting and count the loads: one. Then let the first load
fail and expect the next call to load again.
