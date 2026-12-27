# Recipes on review: 10 seeded diffs, with and without

2026-12-27, bd tea-rags-mcp-hyp8y.14. Does a reviewer find more broken project
rules when `review_changes` lists the recipes to check?

Claude Code 2.1.355, `sonnet`, one run per case and arm. Judge: `opus`, arms
hidden, every comment checked against the code.

- **without**: plugin `tea-rags` 0.59.7 and the tools of `50c79e4d6`.
- **with**: plugin 0.59.8 and the tools of `d8c7cb6f1`; all 123 recipes carry
  `when_on_review`.

Eight diffs break one rule each, two are clean. The eight rules have no
`triggers`. The authors of the conditions did not know the cases, and the author
of the cases did not see the conditions.

## Result

|                                       | without | with     |
| ------------------------------------- | ------- | -------- |
| Reviews that opened the needed recipe | 0 of 10 | 10 of 10 |
| Seeded violation found                | 7 of 8  | 8 of 8   |
| False alarm on a clean diff           | 0 of 2  | 0 of 2   |
| Other real problems named             | 19      | 20       |
| Wrong comments                        | 0       | 0        |
| Trivial comments                      | 2       | 3        |
| Recipes opened, median                | 0       | 3.5      |
| Cost of the 10 reviews                | $5.86   | $5.77    |
| Median time                           | 90 s    | 102 s    |
| Length of the 10 reports, characters  | 25,909  | 33,784   |

The one case only the new arm found is 05, `compare-syntax-nodes`: two syntax
nodes compared with `!==`.

**Delivery works; a gain in violations found is not shown.** One case of
difference on one run each proves nothing. The old arm is near the ceiling
because these seven violations can be worked out from the code around the diff.
The rule decides where the code alone does not tell, as in case 05.

The old arm closed most reviews with "no project recipe was triggered", while 11
to 38 recipes covered each diff. The new arm gives a verdict per kept recipe.

## Limits

- One run per case, one model, one repository with unusually rich guidance
  (navigators, guard tests).
- The arms differ in the whole `mr-review` text, not in the section alone.
- Cells are not indexed: `review_changes` ran only its recipe sections, over the
  cell's own diff; the others answered `built: false`. Other tools read the
  index of the base commit.
- The judge may guess the arm from the shape of a comment.
- Case 06 is the weakest seed: the same JSON already says that Qdrant is
  unreachable. The key accepts either branch of the defect.
- Transcripts hold every tool call and the first 500 characters of each result.

## write-recipe, cases R29 and R30 of `../evals.json`

One run each on `sonnet`, stand `../2026-12-24-component-rules/repro` with the
tool schemas of this branch.

| Case                                | Result                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------ |
| R29 rule about an omission          | pass: `when` and `when_on_review`, no `triggers`, no violation in a line |
| R30 rule only a finished diff shows | pass: `when_on_review` alone, no `triggers`                              |

Codex was not run on any of these: owed.

## Files

`cases/` diffs and titles, `key/` answers, `runs/` report, meta and transcript
per cell, `grades/` verdicts, `repro/` the stand: `run.py`, `judge.py`,
`stub.py`, `scripts/`.
