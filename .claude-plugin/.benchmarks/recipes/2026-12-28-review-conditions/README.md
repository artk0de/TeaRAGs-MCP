# Do the `when_on_review` lines fire on the right diffs, 2026-12-28

Sample check of the 123 recipes marked on 2026-12-27 (bd tea-rags-mcp-vdzkw):
ten recipes, one from each of ten random directories (seed 1228), three diffs
each: breaks the rule, keeps it, same area but another subject. The diffs are in
`recipes/<topic>/<slug>.evals.json`.

The diffs were written from `what` and the body with `when_on_review` cut out,
except `processes/check-process-is-alive`, whose lines were known. Each broken
diff avoids the literals of `triggers`. `sonnet`, one run per cell, shuffled
diffs. The arm with the recipe got the rule list `find_recipe(mode: "review")`
returns for these files (1 to 36 rules). 32 runs, $0.91.

| Question                                            | With recipe | Without |
| --------------------------------------------------- | ----------- | ------- |
| rule picked on the diff that breaks it              | 10/10       |         |
| rule picked on the diff that keeps it               | 10/10       |         |
| rule left out on the diff about another subject     | 10/10       |         |
| violation found, three diffs in one prompt          | 10/10       | 9/10    |
| violation found, broken diff alone in the prompt    |             | 9/10    |
| diff that keeps the rule accepted (after the fixes) | 10/10       | 9/10    |

The violation missed without a recipe: a state file inside the directory that
every snapshot save replaces (`ingest/store-state-per-collection`). Alone,
`errors/throw-typed-error` was found in part: the lost cause, not the class.

## Two cases were wrong

In round 1 the arm with the recipe called two "keeps" diffs violated, and was
right: one passed a raw `AbortError` on, one did not chain its writes. Both
rules are in the recipe body. The cases were corrected and passed in round 2; no
recipe was changed.

## Limits

- No failing recipe of ten still allows up to 26 % failing ones among all 123
  (95 % bound).
- The diffs are short and about one thing. A real merge request is not.
- The arm with the recipe also had its body in the prompt, as
  `write-recipe/references/evals.md` says, which points at the rule under test.
- Three diffs in one prompt show the right code beside the wrong one, and
  answers quote it. The last run without a recipe has the broken diff alone for
  that reason.
- Written and graded by the same session.
- `runs/plugins_change-plugin-content-with-r1.json` says `listedByTool: false`:
  the runner of round 1 could not read a list of one recipe. Fixed; the tool
  does list the recipe.
