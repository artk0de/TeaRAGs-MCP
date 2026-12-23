---
when:
  - write enrichment output for a file or method that was skipped
  - a file with no commits is reported as healthy or brand new
  - stop storing a field that earlier runs wrote
  - compute a ratio or average for chunks with too few commits to measure
  - files never analyzed show zero bug fix rate and look perfectly healthy
what:
  Leave a value that was not measured out of the overlay and declare it optional
  in types.ts, never store 0 for it
tags: [git, payload, signal]
strength: must
paths:
  - "src/core/domains/trajectory/git/**"
---

# No measurement is not zero

`commitCount: 0` is a fact: the window was read and held no commit. A rate or an
age over no commits is not a fact, so it is left out.

```ts
// types.ts: `bugFixRate?: number` in the overlay interface, then
const FILE_OPTIONAL_OVERLAY_KEYS: Record<
  OptionalOverlayKey<GitFileSignals>,
  true
> = {
  lastModifiedAt: true,
  ageDays: true,
  bugFixRate: true,
};
```

The list matters. An overlay is merged into the stored payload, so a key that is
only omitted keeps its old value; a listed key is deleted. The compiler demands
the entry once the field is optional.

When a whole unit is declined by policy, such as a file over
`chunkMaxFileLines`, write no numbers at all. `shouldEnrich` answers
`"file-only"` and the pipeline stamps `skippedAs`.

Why: 0 of 0 commits read as a healthy bug-fix rate and passed `battleTested`
(tea-rags-mcp-i6tkc). Methods of oversized files published `commitCount: 0`, the
same as code nobody ever changed (2brzq). An age of 0 read as committed today
(7fx3).

Verify: enrich a unit with data, then again without; the key must be gone. See
`tests/core/domains/trajectory/git/provider-window-only-counters.test.ts`.
