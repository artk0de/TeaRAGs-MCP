---
when:
  - warn the user that the index was built with an older version or setting
  - detect that stored data no longer matches what the current build produces
  - the status shows two different reindex commands for one project
  - a staleness warning must tell users which command to run after an upgrade
  - search quietly returns outdated results after upgrading and nothing says so
when_on_review:
  - the diff adds a comparison of a stored version, setting or schema with the
    current one
  - the diff adds or changes a class that implements IndexDriftMonitor, or its
    registration in createIndexDriftReporter
  - the diff adds a message that tells the user the index is outdated
  - the diff adds or moves the write of a stamp that a drift monitor reads
what:
  Add an IndexDriftMonitor and hand it to IndexDriftReporter, never print a
  warning or a reindex command of your own
tags: [index_drift]
paths:
  - "src/core/domains/maintenance/drift/**"
  - "src/bootstrap/factory.ts"
  - "src/cli/prime/**"
---

# A new staleness check

```ts
export interface IndexDriftMonitor {
  readonly axis: IndexDriftAxis;
  check: (collectionName: string) => IndexDriftFinding[];
}
```

1. The index run writes a stamp: registry entry or stats file.
2. The monitor compares the stamp with the current value and returns findings
   with a remedy (`incremental`, `recompute`, `force`). It reads the two values
   and does nothing else: no throw, no spawn, no repair.
3. Register it in `createIndexDriftReporter` (`src/bootstrap/factory.ts`).

The reporter folds the remedies of all monitors into the one strongest `Run:`
line and shows a report once per process until it changes.

Two traps:

- Never compare with `process.env`. Take the effective environment of the
  project through the constructor, as `EnvDriftMonitor` does; the bare process
  reports drift for every project with settings of its own.
- Only the run that rebuilt the layer may advance the stamp. An incremental run
  that writes it clears the warning without fixing anything.

If a migration repairs the same axis, both call one judgement function
(`judgeStatsContract`), or the report shows drift no reindex clears.

Full rule: `.claude/rules/index-drift.md`.

## Verify

Test the monitor on equal, different and missing stamps, and the reporter with a
second finding: one `Run:` line.
