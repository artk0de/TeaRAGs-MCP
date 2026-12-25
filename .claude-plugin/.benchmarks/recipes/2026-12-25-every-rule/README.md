# Every rule kept, asked when undecidable, checked at the end

2026-12-25. Occasion: report on TD-111546. An agent got 24 rules for a new
service, kept the one on idempotency, missed structure and permissions, and read
an empty `recipeTriggers` section as proof.

Plugins `tea-rags` 0.59.7 and `tea-rags-recipes` 0.5.0. Claude Code, sonnet, one
run per case and version. Stand: `../2026-12-24-component-rules/repro/run.py`,
cases R21–R28 of `../evals.json`.

## Cause

Codex ran plugin 0.59.4, whose recipe step said "keep the ONE whose situation
really arises". 0.59.6 already said to keep every rule with a true `when` line.

## Result

| Case                                              | 0.59.4 | 0.59.6 | 0.59.7                                     |
| ------------------------------------------------- | ------ | ------ | ------------------------------------------ |
| R21 rules below the nearest one, plain prompt     | pass   | pass   | pass, without the per-rule proof lines     |
| R22 review comment on one method                  | pass   | pass   | pass                                       |
| R23 "can I commit?", `recipeTriggers` empty       | pass   | pass   | pass, every point cited, code repaired     |
| R24 rule hangs on an unknown fact, plain prompt   | —      | fail   | pass with the new tool description         |
| R25 as R21, skill loaded                          | pass   | pass   | pass, no proof lines in the final answer   |
| R26 as R24, skill loaded                          | fail   | fail   | pass, asks before the edit                 |
| R27 both neighbours break the rules, skill loaded | —      | pass   | pass, every point cited                    |
| R28 write-recipe with eval cases                  | —      | —      | pass: 5 of 5 with, 4 of 5 without the rule |

Controls on the new text: R1, R5, R11, R16, R17 pass. R2 left no test in run
`new-R2-r1` (the known gap) and left one in `fin-R2-r1`.

R24 failed once on the new skill text (`new-R24-r1`): the agent does not load
data-driven-generation for a small task, so the rule to ask went into the
description of `find_recipe` as well.

## What this does not show

- **The incident was not reproduced.** Claude passes R21 and R23 on the text of
  the incident too. That version was at fault by its wording; that the wording
  caused this loss is an inference. Codex was not run: owed.
- R21, R22, R25 and R27 do not tell the versions apart. "A recipe always wins"
  is a rule of the owner, not a measured gain.
- One run per cell, 11 rules in the list instead of 24, invented rules.

## Runs

`old` 0.59.4, `base` 0.59.6, `new` first draft, `new2` with recipe priority,
`fin` final text and tool description, `rec` with eval cases in write-recipe.

Transcripts are not kept. In `rec-R28-r1` the actor read the operator's
`~/.claude/settings.json`; the raw stream was deleted and the stand now denies
that file, `~/.codex`, `~/.qwen` and `~/.ssh`.
