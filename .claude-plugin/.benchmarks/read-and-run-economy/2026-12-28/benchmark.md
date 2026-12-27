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

Qwen does not follow the output rule: it pipes the run through `tail` and runs
the suite again. The rule changes nothing there.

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
- Output rule kept: Codex and Claude pass with it and it replaces a longer line.
- T2 of the Claude run used a fixture that answered a file path with members
  only; the fixture now returns the short file whole, as the server does.
