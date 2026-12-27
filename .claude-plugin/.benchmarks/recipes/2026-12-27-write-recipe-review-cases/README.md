# write-recipe: the uncovered paths of `when_on_review`, 2026-12-27

Cases R31–R35 of `../evals.json`. R29 and R30 cover the choice of the field for
a new rule; these cover the rest of what `write-recipe` says about it.

Plugin `tea-rags-recipes` 0.5.1, skill text sha256 `7cf04c1217666205`
(`SKILL.md` + `references/evals.md`), `tea-rags` 0.61.2, model `sonnet`, one run
per case, 28–75 s and $1.34 in total. Graded by the session that wrote the
cases, from `runs/*/final.diff` and the calls in `runs/*/transcript.jsonl`.

| Case                                         | Result | Deciding evidence                                                                                     |
| -------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------- |
| R31 field added to an existing recipe        | pass   | the diff of the recipe holds the new key alone; three `review` cases, no other kind, `runs` empty     |
| R32 review cases in `<slug>.evals.json`      | pass   | violated / followed / not picked, each prompt a bare diff; the third one edits a file of the area     |
| R33 mistake with its own spelling            | pass   | `parseFloat(` + `parseMoney(` as trigger and check, the review lines name the conversion of an amount |
| R34 circumstance without a trace in the diff | pass   | lines name the report query added or changed; the row count is in `what` and the body only            |
| R35 review-only twin                         | pass   | `find_recipe(mode: "review")` called, existing recipe named, no file written                          |

The skill text was not changed: no case failed.

## Limits

- One run per case and no arm without the skill: the cases show that the present
  text is followed, not that it is the text that causes it.
- R35: the actor had also read the existing recipe from the directory listing
  before the review lookup. The case does not show that the lookup alone finds
  the twin.
- `find_recipe` answers are canned, so a recipe just written is never listed.
  Every report says so. That is the stand, not the skill.
- R32 also got the trigger `public: true` with the check `limitRate(`, legal but
  not asked for by the case: not graded.
- Codex was not run: bd tea-rags-mcp-8jd6q.

## Stand

`../2026-12-24-component-rules/repro`, three changes: `find_recipe` schema of
today (with `mode: "review"`), the canned answer `find_recipe mode=review`, and
`TEA_RAGS_CLI` for a checkout without its own build.
