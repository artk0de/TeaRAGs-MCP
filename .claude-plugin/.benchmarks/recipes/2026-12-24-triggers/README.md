# Recipe triggers replayed over history

Date: 2026-12-24. For every commit that touched `src`, `tests`, `scripts`,
`plugins` or `benchmarks`, `repro/scripts/replay.mjs` asks what the
`recipeTriggers` section would have said about the recipes of today: a trigger
on an added line of a covered file, with the `check` present (`followed`),
missing (`unchecked`) or not declared (`unverifiable`).

The end-of-turn hook stops an agent for `unchecked` rows only, so a false row
costs one model turn.

| Recipes                         | Commits              | Recipes with triggers | `unchecked` rows | `unverifiable` rows | Commits with an `unchecked` row |
| ------------------------------- | -------------------- | --------------------- | ---------------- | ------------------- | ------------------------------- |
| before this pass                | last 800             | 23                    | 20 or more       | 25                  | 20 (2.5 %)                      |
| after                           | last 800             | 42                    | 27               | 0                   | 22 (2.8 %)                      |
| after                           | last 3000            | 42                    | 163              | 0                   | 133 (4.4 %)                     |
| after, commits not used to tune | the 1670 before them | 42                    | 193              | 0                   | 126 (7.5 %)                     |

Of the 17 `unchecked` rows in code before this pass 9 or 10 were real breaches.
The three agents who wrote the new pairs judged their own rows on the last 3000
commits: 151 real, 8 false, 4 unsure. From the 193 rows of the older commits,
the ones nobody tuned on, the parent session read 45 (every second one of the
newer part) from the matched line alone: 1 or 2 were clearly false.

"Real" means a breach of the rule as it reads today. Many of those commits are
older than the helper the rule names, so the counts say how precise a literal
is, not how often people ignored a rule.

78 recipes have no triggers. Their mistakes are a wrong place, a missing step or
an order, or are spelled like ordinary code.
