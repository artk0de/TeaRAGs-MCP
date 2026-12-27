---
when:
  - change how commit counts, authors, churn or any other stored git metric is
    computed
  - fix a wrong value in the stored commit statistics
  - existing indexes keep old numbers after a metric was corrected
  - fix how merges or bug-fix commits are detected, for existing users too
  - old and newly edited files carry churn computed by different formulas after
    upgrading
when_on_review:
  - the diff changes how a stored git.* value is computed
  - the diff changes which commits, lines or authors a git metric counts
  - the diff changes GIT_TRAJECTORY_ALGORITHM_VERSION
what:
  Raise GIT_TRAJECTORY_ALGORITHM_VERSION once per release when the same history
  now writes different git.* values
tags: [git, versioning, storage]
paths:
  - "src/core/domains/trajectory/git/**"
---

# A corrected metric and old indexes

```ts
// src/core/domains/trajectory/git/algorithm-version.ts
export const GIT_TRAJECTORY_ALGORITHM_VERSION = 4;
```

An incremental run touches only changed files. After a fix, the rest of the
index keeps the old numbers and one ranking mixes both. The payload keys are the
same, so the schema check sees nothing. The version is what makes the drift
report recommend `--force-enrichments git`.

1. Raise the number and add a line to the list in the file's comment: what
   changed and the bead id.
2. One raise per release. If the current number is not released yet, extend its
   line instead.
3. No raise when every stored value stays the same: speed, caching, logs, or a
   change on the read path.

Changed labels or percentiles in a descriptor do not count: they are statistics,
not `git.*` values.

Do not ask for `--force`. It embeds everything again, which this does not need.

Verify: compute the payload of one fixture repository before and after.
Different output needs the raise; identical output does not.
