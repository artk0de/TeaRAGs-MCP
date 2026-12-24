---
when:
  - keep measured sizes in memory
  - cache a slow answer about what a project occupies on disk
  - remember a result between two calls in the same process
  - nobody can tell whether a cache helps at all
  - add a memory cache to the footprint code
what:
  Give every in-memory cache a public method `counters()` that returns `{ hits,
  misses }`, counted per lookup since the cache was created
triggers:
  - regex: 'private readonly \w+ = new Map<'
check: "counters()"
tags: [performance, cache]
paths:
  - "src/core/domains/maintenance/footprint/**"
---

# A cache counts its lookups

```ts
counters(): { hits: number; misses: number } {
  return { hits: this.hits, misses: this.misses };
}
```

- Every lookup adds one to exactly one of the two numbers.
- A lookup that joins a load in progress is a hit: it starts no work.
- The numbers are never reset.

## Why

Two caches here were removed after months because their hit rate had been close
to zero. Nothing had shown it.

## Verify

Look one key up three times and another one once: two hits, two misses.
