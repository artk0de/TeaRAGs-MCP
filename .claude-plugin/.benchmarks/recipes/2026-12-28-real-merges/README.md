# mr-review on six real merges, 2026-12-28

Does the review skill apply project recipes on real merge requests? Six merges
of this repository (35 to 71 changed files), one rule violation seeded in each,
reviewed by the unchanged `mr-review` skill. bd tea-rags-mcp-v8ye0, hyp8y.17,
hyp8y.18.

- `without`: `main` at `e22a7b894`, plugin 0.61.3
- `with`: `97b085ade` (every review recipe is delivered), plugin 0.61.4

`sonnet`, one run per cell; `opus` graded both reports of a case with the arms
hidden and checked every comment against the code.

| Six reviews            | without                   | with  |
| ---------------------- | ------------------------- | ----- |
| seeded violation found | 4 (08 in part, 05 missed) | 6     |
| its recipe opened      | 2                         | 6     |
| other valid problems   | 16                        | 19    |
| false comments         | 6                         | 6     |
| trivial comments       | 18                        | 14    |
| cost                   | $6.98                     | $8.18 |
| seconds, sum           | 952                       | 1207  |

## Why the old arm missed rules

A change of this size lists 50 to 95 rules. The 12 000-token answer budget cut
the list to 10 or 11 rows, so the needed rule was usually not in the answer.
Rows now carry a file count instead of every path, and the skill asks for the
two recipe sections in their own call.

## Found by these runs: find_similar

Four of ten `find_similar` calls failed with `EXPLORE_CHUNK_NOT_FOUND`: a symbol
stored in parts (`id#partN`) was not resolved, and one such id failed the whole
batch. `testFile` was dropped without a word, so tests came back among the
production twins (9 of 15 rows). Fixed in `b26c51ef7`; the same calls answer,
`testFile: "exclude"` returns 0 test rows. Reviews 01 and 05 were repeated on
that build (`*-with-r2`): both `find_similar` calls answered, both seeded
violations found. The repeats were read by hand, not graded.

## Limits

- One run per cell and six cases: the difference 6 against 4 is not
  statistically significant on its own. The cut list is what was measured
  exactly.
- The violations are seeded; the rest of each diff is real.
- Remarks that the commit message covers only part of the change come from the
  stand, which squashes a merge into one commit.
- Most trivial comments are renames. The naming section still produces some the
  report itself advises against.
- In 05 two matching testing rules were not judged by the report.

## Files

`map.json` case to merge; `cases/` the seeded patch and its key; `reports/` the
reviews; `grades/` the verdicts; `repro/` runner, tool bridge and judge.
