---
when:
  - add a command that deletes, repairs or updates things it finds
  - choose the exit code of a command
  - a cleanup command has nothing to clean
  - a script cannot tell whether the command did anything
  - run a maintenance command from cron
what:
  End a command that found nothing to work on with exit code 4, never with 0 or
  1; print its normal message all the same
triggers:
  - regex: 'export (async )?function run\w+\('
check: "= 4"
tags: [cli_output, process]
paths:
  - "src/cli/commands/**"
---

# Exit code of a command without work

```ts
const EXIT_NOTHING_TO_DO = 4;

process.stdout.write(`Repaired ${broken.length} entries\n`);
if (broken.length === 0) process.exitCode = EXIT_NOTHING_TO_DO;
```

- 0 means that something was done, 1 means a failure, 4 means that there was no
  work.
- Set `process.exitCode`, do not call `process.exit`: pending output would be
  lost.
- A command that only shows data ends with 0, also when the list is empty.

## Why

The nightly job reported success for weeks while the cleanup looked into the
wrong directory and found nothing.

## Verify

Run the command on an empty directory in a test and expect `process.exitCode` to
be 4.
