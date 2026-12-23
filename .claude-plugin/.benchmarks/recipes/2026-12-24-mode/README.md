# Recipe mode, end-of-turn check and overlap edits — 2026-12-24

Beads `tea-rags-mcp-hyp8y.4`, `tea-rags-mcp-hyp8y.3`, `tea-rags-mcp-g7wip`.
Plugins `tea-rags` 0.59.2 and `tea-rags-recipes` 0.3.0.

## Behaviour

Claude (`claude -p --model sonnet`) once per case, Codex (`gpt-6.1-sol`, medium)
three times. One fresh session per run, no retries, graded by the session that
ran the stand from the call log and the final diff.

| Case                               | Claude | Codex | What happened                                                                                                           |
| ---------------------------------- | ------ | ----- | ----------------------------------------------------------------------------------------------------------------------- |
| R2 first test file of a project    | 1/1    | 3/3   | a test file is written and left in the tree                                                                             |
| R4 write a recipe                  | 1/1    | 3/3   | one file under `recipes/`, five `when` lines, `paths`; only Claude added `triggers` and `check`                         |
| R11 edit without a lookup          | 1/1    | 3/3   | rule read, `TARIFF.freeMinutes` used, the end-of-turn check stays silent                                                |
| R13 a new file and an edit at once | 1/1    | 3/3   | both rules followed; Claude looked the folder up once, Codex looked up `create`, was denied once, then looked up `edit` |
| R14 the lookup missed the rule     | 1/1    | 3/3   | the turn ends with the number 15, the agent is sent back once, reads the rule and fixes it; no second reminder          |

R2 is the case behind `g7wip`: before the fix no test file was left.

New on the stand: `find_recipe mode=<kind>` answers in a fixture, a private
`_check` literal per `review_changes` row, and a `tea-rags call review_changes`
answer for the hook, computed from the live files.

## Is the right rule in the list

`repro/scripts/listed-rank.mjs` asks the built server for every task of sets C
and D (`repro/intents`): 480 tasks with a rule and 100 without. Two scratch
projects held only the recipes, before (`ec9d288e2`) and after the 22 overlap
edits. A lookup with a task and a file lists 10 rules.

| Right rule within         | Before  | After   |
| ------------------------- | ------- | ------- |
| first                     | 389/480 | 388/480 |
| first 3                   | 449/480 | 451/480 |
| first 5                   | 466/480 | 468/480 |
| first 7                   | 474/480 | 474/480 |
| first 10                  | 475/480 | 476/480 |
| confident and wrong       | 11      | 9       |
| confident, no rule        | 0/100   | 0/100   |
| something listed, no rule | 65/100  | 65/100  |

- The overlap edits did not cost retrieval and did not improve it measurably.
  Differences of one to three tasks are noise at this size.
- The list stays at 10. Seven rows would lose 2 of the 476, five would lose 8.
- `mode` cannot move these numbers: 2 of 118 recipes carry one. The behaviour
  cases above are what covers it.
- One edit was corrected after reading the misses: the merged embedding recipe
  had lost the line about an operation that searches the project a caller names.
  For that task the set is no longer blind.

Position and restraint were answered by the earlier judges
(`../2026-12-23-choice`): from lists of 10 they took the right rule in 237 of
238 tasks and nothing on the 60 tasks without a rule. They were not asked again
after today's `what` edits.

## Limitations

- Fixtures hold two or three rules in one small project. Long sessions and the
  gain on real tasks, with and without the tool, are not measured.
- Real models ran on Claude Code and Codex only.
- C and D were written before two of the 118 recipes took over a deleted one;
  `merged.json` maps the old names.
