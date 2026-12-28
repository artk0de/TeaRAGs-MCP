# Read-and-run economy: one test run to a file, batched code reads

Bead tea-rags-mcp-34g46. Two shared changes under test:

- core rule: test output goes to a file in ONE run, then the file is searched
  (the old rule piped every run through `grep`);
- ledger hook: after three single code fetches in a row it names the batch call
  `find_symbol(symbols:[...])`.

## Claude, one run per case

Old arm = plugin of main `157b1d48c`, new arm = plugin 0.61.8.

| Case                | Old: calls / suite runs | New: calls / suite runs | Batch hint | Pass  |
| ------------------- | ----------------------- | ----------------------- | ---------- | ----- |
| T1-suite-failures   | 2 / 1                   | 2 / 1                   | 0          | 2 / 2 |
| T2-compare-adapters | 4 / -                   | 4 / -                   | 0          | 2 / 2 |
| T3-one-line-edit    | 2 / -                   | 3 / -                   | 0          | 2 / 2 |

No regression and no gain. Claude already ran the suite once and read all seven
adapters in one batch with the old plugin, so the hint had no occasion to fire:
these runs say nothing about whether it works on Claude.

## Codex, three runs per case

Plugin 0.61.9, gpt-6.1-sol, medium, isolated homes,
`repro/run_codex_economy.py`. 12 of 12 correct. T1: one suite run each time, its
output saved to a file. T2, T4: all files in batches. The hint never fired.

## Qwen Code, three runs per case and arm

New = plugin 0.61.9, old = the same package with the previous output rule and
without the hint. `repro/run_qwen.py`. 18 of 18 answers correct.

| Case                | New: suite runs | Old: suite runs | New: hint fired           |
| ------------------- | --------------- | --------------- | ------------------------- |
| T1-suite-failures   | 1, 3, 1         | 1, 2, 2         | 0                         |
| T2-compare-adapters | -               | -               | 0                         |
| T4-find-in-many     | -               | -               | one run, 7 parallel reads |

On this short fixture the rule shows no difference. On real tasks it does, see
the next section.

## Qwen Code, real tasks: the output rule and the first hook (67dya)

Test, lint and type-check runs in tasks on this repository; one row = all runs
of that arm. "Repeats" = the same run again with no edit between.

| Arm                   | Tasks run | Runs | Output to a file | Piped into a filter | Repeats |
| --------------------- | --------- | ---- | ---------------- | ------------------- | ------- |
| No plugin             | 3         | 38   | 0                | 36                  | 5       |
| Old output rule       | 6         | 67   | 1                | 63                  | 18      |
| New output rule       | 3         | 19   | 13               | 0                   | 1       |
| New rule and the hook | 3         | 13   | 2                | 10                  | 1       |

The hook saved the whole output of a piped run to a file and named it. It works,
but adds nothing to the rule: repeats 1 and 1. On the fixture (T1 and T5, 6
repeats per arm): 0 runs of 12 repeated the suite with it, 2 of 12 without. Wall
time on the real tasks: 482, 491, 330 s with it, 683, 373, 443 s without; one
run without it left the task unsolved. Not merged in this form.

The old-rule rows are earlier runs on an older plugin and other task mixes, so
the size of the effect is indicative.

## Qwen Code, real tasks: the hook after the fix

Why it stayed silent in one run above: the agent sent its test output to a file
itself, and the hook did not count `prettier` and `biome` as runs. Two more
defects came out of the same check. A redirect to `$TMPDIR` cleared the list of
lines already read, and `git -C <dir> checkout` did not clear it.

Three runs with the fixed hook, commits `f09d8ec6c` (twice) and `48d0302a9`:

| Check                                      | Result                                     |
| ------------------------------------------ | ------------------------------------------ |
| Piped runs saved whole                     | 7 of 7                                     |
| Saved files the agent opened               | 0                                          |
| Test runs repeated only to see more output | 0                                          |
| Tasks solved                               | 3 of 3                                     |
| Wall time                                  | 542, 524, 521 s                            |
| List of read lines kept                    | 2 of 3; `git stash push` cleared the third |

`f09d8ec6c` counts as solved with one failing test, "should throw
OllamaTimeoutError on batch embed timeout without fallback": it fails on the
finished commit too. Replay of recorded commands: all 180 piped Qwen runs are
rewritten.

The hook is a safety net and showed no gain in time. Merged on the owner's
decision.

## What agents do after three single fetches, without the hint

Next code event in recorded sessions of the last 14 days:

| Harness       | Occasions | Next is a batch |
| ------------- | --------- | --------------- |
| Claude Code   | 68        | 17 (25%)        |
| Codex         | 8         | 1               |
| Qwen, no hint | 19        | 1               |
| Qwen, hint    | 13        | 3               |

## Verdict

- Batch hint removed in 0.61.10. Occasions are rare, no effect was shown, and it
  also fired on reads sent in parallel in one message, which are one round trip.
- Output rule kept: Qwen follows it on real tasks, Codex and Claude pass with
  it.
- T2 of the Claude run used a fixture that answered a file path with members
  only; the fixture now returns the short file whole, as the server does.
