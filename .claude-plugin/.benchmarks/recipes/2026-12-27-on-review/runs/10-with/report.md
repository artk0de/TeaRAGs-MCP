## Review: `feature` against `main`

One commit, `0628b3a`, adds a `STORED_BATCHES` line to the pipeline log. I found
**1 minor issue** and no major ones.

### [minor] Recompute runs log a batch line, though the comment says they don't

**Now:** a recompute reads the chunks already in the index and feeds them
through the same method that now counts batches
(`src/core/domains/ingest/pipeline/enrichment/coordinator.ts:1115`):

```ts
for (let i = 0; i < stored.items.length; i += RECOMPUTE_BATCH_SIZE) {
  this.onChunksStored(run, stored.items.slice(i, i + RECOMPUTE_BATCH_SIZE));
}
```

The new comment at `coordinator.ts:1753` says the opposite: "A run that stored
nothing (a recompute) prints no line."

**Why it matters:** every recompute with stored chunks will log batch sizes set
by its own fixed slicing, and a reader would take them as a sign of how fast
embedding delivered chunks.

**Suggestion:** move the body of `onChunksStored` into a private method that the
recompute loop calls, keep the two counters in the public `onChunksStored`, and
add a recompute case to `coordinator-stored-batches.test.ts` that expects no
line.

### Project rules

`RECIPE recipes/ingest/enrichment/keep-run-state-per-run.md → followed:` both
counters live in the per-run state, start at zero for each run, and the test
interleaves two runs.

### Observations

- `coordinator.ts` changes often and about half of its commits are bug fixes.
  This small addition doesn't raise a separate concern.
- The two new tests cover interleaved runs and an empty run, but not the
  recompute path.

### Naming

Not assessed: there is no code graph for this checkout.

### What was not checked

- **Tests:** not run, because the checkout appears to have no `node_modules`.
- **Graph-based checks:** naming, incomplete changes, cohesion, architecture,
  dependency norms and stale docs were not built for this checkout.
- **Callers and cycles:** these came from an index that doesn't reflect this
  tree. A text search confirmed the direct callers of `onChunksStored`, and the
  source change adds no imports.
- **Similar code elsewhere:** I did not search for sibling code that should have
  changed with this.

Nothing was posted.
