## Review of `feature` against `main` (1 commit, 5 files)

The signal is wired in correctly: it's registered, it reads both file and chunk
contributor counts, and both fields exist in the payload. I found one scoring
problem and two smaller gaps. I didn't run the tests because this checkout has
no `node_modules`.

### Major

**`src/core/domains/trajectory/git/rerank/derived-signals/contributor-spread.ts:21`:
code with a single contributor can get the top score.** The score is the count
divided by the 95th percentile of counts, and `defaultBound = 6` applies only
when no percentile is available. Where nearly all code has one recent
contributor, that divisor is 1, so one person scores 1.0, the same as several.
**Fix:** use
`Math.max(ctx?.bounds?.[…] ?? this.defaultBound, this.defaultBound)` for both
bounds, and add a test with both bounds set to 1.

### Minor

- **`website/docs/api/tools.md` (the "Available weight keys" list): the new key
  is documented in only one place.** Readers of this list, or of the signal
  table in `website/docs/introduction/core-concepts/reranking.md`, won't find
  `contributorSpread`. **Fix:** add it to both, as you did in
  `git-enrichments.md`. `search-strategies/index.md` has another key list, which
  was already incomplete before this change.
- **`tests/core/domains/trajectory/git/signals.test.ts:14`: the test title still
  says 15 descriptors, but it now asserts 16.** **Fix:** rename it to 16. In
  `derived-signals/sources.test.ts`, also add `"contributorSpread"` to
  `BLENDED_SIGNALS`, so the shared file-and-chunk check covers it.

### Observation

No preset uses `contributorSpread`, so it only affects ranking when someone
gives it a custom weight. If the commit's "rank by how many people recently
worked on the code" meant a ready-made preset, that isn't in this branch.

### Naming

Not assessed: the naming check couldn't run because this checkout has no code
graph.

### Coverage of this review

- **Not assessed:** naming, incomplete changes, cohesion, architecture,
  dependency norms and stale doc references, all for the same missing-graph
  reason.
- **Import cycles:** none were reported, but the graph was still building, so
  that doesn't clear the new file.
- **Project recipes:** none were triggered.
- **Index:** this tree isn't the project's registered checkout, so I didn't
  reindex. I reviewed the new files from the diff.

Nothing was posted.
