# Recipes on review, Codex arm, 2026-12-28

Do `write-recipe` and the "Project recipes" part of `mr-review` work on Codex?
codex-cli 0.179.0, `gpt-6.1-sol`, reasoning medium, one isolated `codex exec`
per case and run. Main `98a93a00f`, bd tea-rags-mcp-8jd6q. `reviews.json` and
`write-recipe.json` hold the answers; JSON, because the index skips it and the
next round must not find them.

## mr-review, the ten diffs of `../2026-12-27-on-review`

Codex listed the rules and wrote its report without opening one. After the fix
it opens them and finds what they are about.

| Text of the skill              | Reviews | Needed recipe opened | Seeded violation found | False comments |
| ------------------------------ | ------- | -------------------- | ---------------------- | -------------- |
| before, plugin 0.61.4 (`r1`)   | 10      | 3                    | 4 of 8                 | 0              |
| fourth wording (`h`, `i`)      | 30      | 29                   | 23 of 24               | 0              |
| last wording, 0.61.5 (`j`)     | 12      | 11                   | 10 of 10               | 0              |
| Claude `sonnet`, fourth (`c2`) | 10      | 10                   | 8 of 8                 | 1              |

No false alarm on the two clean diffs in any row. `opus` graded the reports with
the round hidden and checked every comment against the code.

- `h1` of case 01 skipped the step. That led to the last wording: the flow
  scheme at the top of the skill now names it.
- `j1` of case 01 opened five recipes, not the needed one, and found the
  violation from the code.

What moved the result, in order: a `### Project rules` block of its own (8 of
10); the same block inside the one Codex already copied for Naming (9 of 10);
the rule "kept but not opened = report not ready" moved from the end of the file
into the step, plus a printed `KEPT` line (29 of 30). Codex reads the first 220
or 240 lines of a skill and often stops there.

## write-recipe, cases R29-R35 of `../evals.json`

| Case                            | Before | After                   |
| ------------------------------- | ------ | ----------------------- |
| R29, R31, R32, R33, R34         | 3 of 3 | 3 of 3                  |
| R30 review-only rule            | 0 of 3 | 2 of 3 word for word    |
| R35 the rule exists as a recipe | 0 of 3 | 3 of 3, nothing written |

- R30: the recipe itself is right in every run. The report did not say that no
  lookup before an edit returns it. In the third run it now says "applies during
  finished-MR review, never during coding".
- R35: Codex rewrote the existing recipe from top to bottom.
- The five other cases were repeated on the text before the last move of the R30
  line; only R30 was run on the final one.

## Were the answers served from a cache?

No sign of it. No response id occurs twice, every run has its own thread, home
and paths, and the first request of a run had 0 to 7 936 cached of about 15 000
input tokens: the shared system prompt. This cannot prove that the service never
reused an answer.

## Void runs

- Ten Claude runs (`c1`): the sandbox closed Claude's own temp directory, so its
  shell did not start.
- Twelve Codex runs: a search answer held reports of earlier rounds from
  `.claude-plugin/.benchmarks/`, which are in the index. The bridge now drops
  such rows; the nine of them in round `h` were repeated as `i`. No later run
  received one.

## Limits

- The wording was tuned on the same ten diffs it was measured on.
- The last wording has three runs for case 01 and one for the others; Claude ran
  on the wording before it, one flow line shorter.
- Codex leaves other parts of the review undone and says so: callers, similar
  code, documented invariants. Not part of this work, bd tea-rags-mcp-7tck6 (61
  of 69 reports say so).
- 03 and 05 did not apply to today's main; `cases/` has them merged by hand, the
  tests they touch pass.

## Stand

`repro/`: `run_write_recipe.py` and `run_review.py` on top of
`../2026-12-23-codex/repro`, `run_claude.py`, `scripts/bridge.mjs` (real tools
of the build on a worktree with the same change), `stub.py`,
`scripts/server_info.mjs`, `judge.py`, `table.py`.
