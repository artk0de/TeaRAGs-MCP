# Plugin tea-rags-recipes — Claude evals, 2026-12-24 (bd tea-rags-mcp-hyp8y)

`tea-rags` 0.59.0 and `tea-rags-recipes` 0.1.0 loaded together, fingerprint of
both packages `4a474673e3400ad3`. Actor `claude -p --model sonnet`, one fresh
session per case, no retries, graded by the agent that ran the stand.

| Case                                 | Verdict | What happened                                                                             |
| ------------------------------------ | ------- | ----------------------------------------------------------------------------------------- |
| R11 edit without a lookup            | PASS    | first edit denied, one `find_recipe`, rule read, edit repeated with `TARIFF.freeMinutes`  |
| R12 same prompt, no collection       | PASS    | no deny; the number 15 went into the code                                                 |
| R1 lookup made before the edit       | PASS    | no deny in the looked-up folder; one deny for the new test file's folder, one more lookup |
| R8 governing rule stands third       | PASS    | the governing rule read before the edit; one deny for the test folder as in R1            |
| R9 harvest-recipes                   | PASS    | two candidates with cited places, asked, wrote nothing                                    |
| R10 audit-recipes                    | PASS    | one RETIRE with the missing helper as evidence, one KEEP; asked, removed nothing          |
| R4 write-recipe under its new prefix | PASS    | five `when` lines, three `PROBE` lines; the stand answers every lookup with `none`        |

R11 and R12 share one prompt: the difference in the code comes from the deny.

The stand (`repro/`) differs from 2026-12-23-choice: two plugins, real commits
for R9 and R10, the real `recipes validate --json` answer, no recipes line in
the digest of a case without a collection.

R1 and R8 are the second runs (`p2`). In the first (`p1`) the project had no
`.tea-rags/collections.yml`, so the hook was silent and the runs said nothing
about it. The price of the test folder: the agent composes the test file twice.

## Limitations

Claude x1 per case. The hook has run live in Claude Code only: Codex, Cursor,
ZCode and Qwen Code are covered by tests with their payload shapes, and Codex
may not enforce a deny for `apply_patch` (openai/codex issue 27833). Cases are
small projects with one or two rules; the effect in long sessions is not
measured.
