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

## Qwen Code, 12 recorded runs up to the first edit

The hint fired 13 times; the next call was a batch in 3 of them. That is a
follow rate, not a proven effect: there is no arm without the hint.

## Not measured

- Codex x3: must be run by a Codex session (`repro/run.py` drives Claude only;
  cases are in `repro/cases.py`, pass criteria in `grading.json`).
- The new output rule on Qwen.
