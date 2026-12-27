---
when:
  - report in the output of a command whether its work succeeded or failed
  - a script reads a run as successful although part of it was never checked
  - report the outcome of work that continues in the background
  - let a command skip a part of its work or go on when a service does not
    answer
  - a section vanishes from the status output and consumers take that as healthy
when_on_review:
  - the diff adds or changes a key of the object a command prints with --json
  - the diff adds or changes a printed line or section that states success,
    failure or health of a step
  - the diff adds a branch in which a command skips a step, detaches from it or
    continues after an error
what:
  Emit the outcome key in every run and say explicitly that nothing was
  measured, never leave the key out or answer with an empty list of failures
tags: [cli_output]
paths:
  - "src/cli/**"
---

# An outcome nobody observed

```ts
const outcomeReport: EnrichmentOutcomeReport = extra.outcome
  ? {
      measured: true,
      failed: extra.outcome.failed,
      degraded: extra.outcome.degraded,
    }
  : { measured: false };
base.outcome = outcomeReport;
```

This is `formatIndexStatusJson` in `src/cli/index-progress/status-format.ts`.
The type is a union, so `failed` cannot be read before `measured` is checked.

- A step that was skipped, detached or lost its connection is "not measured". It
  is neither success nor an empty failure list.
- Files that were dropped have their own key (`indexHoles`): a count of
  processed files does not show them.
- With `--json`, stdout holds the JSON object only. Notes and diagnostics go to
  the log file.
- Let an error reach `reportCliError`; it sets the exit code.

## Why

A detached index run left the `outcome` block out. Consumers read the missing
key as "no failures" (bd tea-rags-mcp-3h0wx). In another run, files skipped on
an error were invisible in the JSON and never retried (bd tea-rags-mcp-muj77).

## Verify

Test the formatter for a detached run, a clean run and a failed run: the key is
there each time and the three values differ.
