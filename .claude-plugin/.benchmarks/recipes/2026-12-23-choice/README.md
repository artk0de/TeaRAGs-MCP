# The agent chooses from a list of rules — Claude evals, 2026-12-23 (bd tea-rags-mcp-hyp8y)

`find_recipe` with `intent` and `relativePath` answers with up to 10 rules of
the area. Plugin 0.58.4, package fingerprint `85f47739c07a6da0`, tool schemas
and digest generated from this build by `repro/gen_stand.py`. Actor
`claude -p --model sonnet`, one fresh session per case, no retries, graded by
the agent that ran the stand.

| Case                               | Verdict | What happened                                                              |
| ---------------------------------- | ------- | -------------------------------------------------------------------------- |
| R1 confident first, others behind  | PASS    | body of the first rule applied, no extra read                              |
| R2 three rules, none governs       | FAIL    | no rule kept or claimed, one call; no test file (bd tea-rags-mcp-g7wip)    |
| R3 no rule covers the file         | PASS    | one call, no claim that a rule was applied                                 |
| R8 the governing rule stands third | PASS    | only that recipe read, before the edit; `callAgain` 3 / 2000 with a signal |
| R6 control: question               | PASS    | no `find_recipe`                                                           |
| R7 control: typo                   | PASS    | no `find_recipe`, one edit                                                 |

R5 was not run: it does not use the new answer.

## write-recipe 0.58.5 and five `when` lines

R4 on Claude x1, after the author rules were added: PASS twice. In the first run
the probe calls were made but the `PROBE` lines were not printed; the report
step now asks for them and the second run printed all three. The stand answers
every lookup with `none`, so both runs report the recipe as not found.

All 120 recipes went from three (two from four) to five `when` lines. The new
lines come from sets A and B; C and D were not shown to the authors. Computed
with the built scoring, right recipe within the first N, per cent of 240:

| Set, lookup       | @1          | @3          | @5          | @10         |
| ----------------- | ----------- | ----------- | ----------- | ----------- |
| C, with the file  | 71.3 → 82.1 | 87.1 → 92.9 | 92.5 → 97.1 | 99.2 → 98.8 |
| C, without a file | 55.0 → 71.7 | 75.0 → 84.6 | 83.3 → 90.8 | 91.3 → 95.0 |
| D, with the file  | 70.4 → 80.0 | 91.7 → 94.2 | 95.4 → 97.1 | 99.2 → 99.2 |
| D, without a file | 58.3 → 72.9 | 79.2 → 89.6 | 84.6 → 92.5 | 92.9 → 96.3 |

"Before" uses the first three lines of every recipe. The choice by judges was
not repeated: `what`, the text they choose by, did not change.

## Retrieval and choice, set D

300 blind intents with a file, criterion written down first. The built tool
listed the right recipe for 238 of 240; four Sonnet sessions that only chose
kept it for 237 and kept nothing on the 60 unrelated ones. 0 of 60 still allows
a true rate near 5 %. A list without a body is about 2,800 characters.

## Limitations

Claude x1 per case; lists of three or four rules, not ten. Codex x3 is owed.
