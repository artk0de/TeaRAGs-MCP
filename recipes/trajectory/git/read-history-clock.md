---
when:
  - compute a date window for reading commits
  - an index of an old snapshot reports everything as dormant
  - count the days up to now in a score, a filter or a commit statistic
  - count commits of the last thirty or ninety days in a git reader
  - on an old benchmark checkout nothing counts as changed in the last month
when_on_review:
  - the diff computes a start date or a time window for reading commits
  - the diff computes an age or a number of days up to the present
  - the diff adds or changes a call of reranker.rerank
what:
  Take now from the history anchor (historyWindowSince, historyNowSec,
  historyClockRerankOption), never from Date.now()
triggers:
  - "nowSec = Date.now()"
  - "nowSec = Math.floor(Date.now()"
  - "new Date(Date.now() - "
check: "historyAnchorSec"
tags: [git, time]
paths:
  - "src/core/domains/trajectory/git/**"
  - "src/core/domains/explore/**"
  - "src/core/api/internal/ops/**"
---

# Which moment is now

`TRAJECTORY_GIT_ANCHOR=head` makes an index measure from its HEAD commit instead
of today. Each run and each request resolves that moment once and hands it down.

While indexing:

```ts
const sinceDate = historyWindowSince(maxAgeMonths, historyAnchorSec);
const nowSec = historyNowSec(historyAnchorSec);
```

While answering:

```ts
await this.reranker.rerank(results, rerank, "semantic_search", {
  signalLevel: originalCtx.level,
  ...historyClockRerankOption(originalCtx),
});
```

- `undefined` means the wall clock. Pass it on; do not replace it with a value.
- A filter that measures age uses the `nowSec` argument of `toCondition`.
- `Date.now()` is fine for durations and logs.

Why: one reader with its own clock disagrees with the rest of the payload, and
nothing fails in the default mode. On a years-old snapshot `recency` read zero
and `maxAgeDays` matched nothing (tea-rags-mcp-zwu7m).

Verify: a fixture repository with commits from years ago and the `head` anchor,
as in `tests/core/domains/trajectory/git/provider-history-anchor.test.ts` and
`filters-history-clock.test.ts`.
