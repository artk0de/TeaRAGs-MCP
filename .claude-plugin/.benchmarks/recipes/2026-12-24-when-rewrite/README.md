# The recipes of this project: `when` rewritten, areas listed whole

2026-12-24, bead tea-rags-mcp-hyp8y.12. The rule sets of
`../2026-12-24-component-rules` were invented; this record measures the 123 real
recipes of this repository. Goal of the owner: an agent keeps at least 95 % of
the rules that are obligatory for its change.

## Result

32 obligatory rules over 30 real tasks, Claude (sonnet), one run per task. The
columns are what the agent kept, "extra" are kept rules not marked obligatory.

| Recipes and list                                 | Set 1    | Set 2    | Set 3   | All                 | Extra |
| ------------------------------------------------ | -------- | -------- | ------- | ------------------- | ----- |
| before: old `when`, 10 by intent + 12 component  | 7 of 11  | 7 of 11  | 6 of 10 | 20 of 32 (63 %)     | 21    |
| rewritten `when`, same list, first look at a set | 10 of 11 | 7 of 11  | 8 of 10 | 25 of 32 (78 %)     | 30    |
| four more lines fixed, same list                 | 11 of 11 | 9 of 11  | 8 of 10 | 28 of 32 (88 %)     | 32    |
| **shipped: the same, area of up to 40 whole**    | 11 of 11 | 11 of 11 | 9 of 10 | **31 of 32 (97 %)** | 44    |

The four lines were changed after sets 1 and 2 had been seen (one line after set
1, three after set 2), so only set 3 is blind for them. The whole list was tried
once, after all three sets, and was not tuned.

The earlier sets with the whole list: held-out component rules 52 of 52 (50
before), fresh 27 of 27, no rule kept on 5 tasks that have none, one of them
with 36 rows.

## What was wrong

- **`when`.** 92 of 123 recipes changed, 149 lines and then 4 more. Most of the
  old lines repeated another line of the same recipe, while a circumstance the
  rule covers had no line; the rest named a step of the solution. Two rules are
  of the component kind now: `add-facade-method`, `bump-language-version`.
- **The list.** At most 36 rules cover a file of these tasks. After the rewrite
  5 of the 7 lost rules had never been listed: they come up only while the code
  is written (a limit on parallel work, a key by file and symbol), so an intent
  taken from the ticket cannot rank them. When listed, 25 of 27 were kept.
  Fifteen rules instead of ten did not help (18 of 22 on sets 1 and 2 against
  17).
- **`paths` of `bump-language-version`** missed the shared chunker, the
  resolution runner and other sources its version stands for.

Price of the whole list: 24 rows an answer instead of 15, and 12 more extra
rules over 30 tasks.

## Finding a recipe

580 blind tasks of sets C and D (`../2026-12-24-mode`), built scoring over the
files, one recipe marked right per task.

| Recipes   | First | In 3 | In 5 | In 10 | Confident | of them wrong | Confident without a rule |
| --------- | ----- | ---- | ---- | ----- | --------- | ------------- | ------------------------ |
| before    | 387   | 451  | 465  | 475   | 234       | 9             | 1 of 100                 |
| rewritten | 389   | 445  | 459  | 477   | 195       | 6             | 1 of 100                 |

Of 480 tasks with a rule. A confident answer carries the body of the rule, so 39
fewer of them mean one more read in those tasks.

## Method

- Authors: six agents (opus), one per group of folders, with
  `repro/author-brief.md`; forbidden to open the benchmarks. Lines that passed
  the check stayed as they were.
- Tasks: three other agents took commits by position, one per area, wrote the
  ticket before opening a rule, then marked the obligatory rules from the diff
  and from copies of the recipes **without `when`**.
- Choice: `../2026-12-24-component-rules/repro/run_choice.py`, the recipe step
  of data-driven-generation, no code access.

## Limits

- One run per task and 32 rules: one rule is 3 %. The interval for 31 of 32 is
  about 84 to 99 %.
- The marks are one agent's. It called several arguable, and some rest on how
  the commit was built.
- The labellers deviated in places: a 6th commit instead of the 5th, and three
  tickets (one in set 1, two in set 3) written after the rules had been read.
- The agent saw the ticket and the path only. In work it has read code by then.
- Codex and Qwen were not measured on these sets, nor was the live index, which
  still holds the old `when`.

## Repeat

    node repro/scripts/retrieval.mjs <checkout> <vector cache> <commit | tree> <out.json>
    RECIPE_LIMIT=40 CHOICE_TASKS=<repro/tasks-N.json> [RECIPE_REF=<commit>] run_choice.py <out> <cache> r1 after

"before" is commit `f11fdefde`.
