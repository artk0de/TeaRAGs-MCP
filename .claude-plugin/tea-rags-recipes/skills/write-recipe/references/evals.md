# Eval cases of a recipe — write-recipe Step 5

Question: does an agent with this recipe do what one without it does not?
Measure first, then tune — a guess about wording is no reason to edit.

## File

`<slug>.evals.json`, beside the draft, later beside the recipe
(`recipes/<topic>/<slug>.evals.json`). JSON only, nothing else: JSON is left out
of every index by default, a markdown file under `recipes/` would be read as a
recipe. Never add it to a collection's `include`, never re-include it with `!`.

```json
{
  "recipe": "recipes/<topic>/<slug>.md",
  "points": [{ "id": "P1", "text": "<one must / must not of the body>" }],
  "cases": [
    {
      "id": "E1",
      "kind": "governed | near | trap",
      "points": ["P1"],
      "prompt": "<task in ticket words>",
      "context": ["<repo path the agent may read>"],
      "expected": ["<checkable in the code it writes: what, where>"]
    }
  ],
  "runs": [
    {
      "date": "<YYYY-MM-DD>",
      "model": "<model>",
      "arm": "without | with",
      "round": 1,
      "passed": ["E1"],
      "failed": { "E2": "<quoted line that breaks P2>" }
    }
  ]
}
```

## Cases — 4 to 8

- `points` = EVERY `must` / `must not` of `what` and body, one each. Every point
  is in ≥ 1 case. A point no case can check → reword the point, or drop it from
  the recipe.
- `governed` ≥ 2, from different `when` lines. COMPONENT → one creates the
  component, one extends it.
- `trap` ≥ 1: the pull towards the mistake is real — neighbour code that does it
  wrong, or a task that is shorter without the rule. The observed failure that
  caused the recipe IS the first trap.
- `near` ≥ 1: same area or topic, no `when` line true. Expected: not picked.
- `prompt` never names the rule, its helper, the recipe or "as usual here".
  Point about place or order → `expected` says where ("called in `run`, before
  the transaction"), not that the call is present.

## Run

Two fresh subagents in parallel, one per arm, all cases in one prompt each. Both
get the prompts, `context` paths and: "Write the code of each case as text. Edit
no file. Do not open `recipes/`, do not call find_recipe." Neither gets `kind`,
`points` or `expected`.

- `without`: nothing more.
- `with`: also a rule list = path, `what`, `when` of the draft AND of the
  neighbours Step 4 returned (≥ 3 rows, draft not first), and the draft's body
  under the list. Per case first `PICK <paths | none>`, then the code.

No subagents here (you are one, or the client has none) → write the file with
`"runs": []`, print `EVALS written, not run`. Never play an arm yourself: you
know the answer.

## Grade, tune

Grade against `expected`, quote the line that decides. Then:

| Result                                          | Do                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------- |
| `with` passes all, `without` fails ≥ 1          | done                                                                         |
| `with`: governed / trap not picked              | the circumstance is missing or narrowed → that `when` line, else `what`      |
| `with`: picked, point broken                    | that point's sentence in the body: explicit place / order, or the example    |
| `with`: near picked                             | the `when` line that is true of it; else `what` names its side of the border |
| `without` passes all                            | rule adds nothing measurable → show the user, ask: drop, or keep as a record |
| case is wrong (expected contradicts the recipe) | fix the case, say so in the report; never loosen `expected` to get a pass    |

One fix per failed case, smallest edit. Then Step 3 again, and a fresh `with`
subagent for the failed cases + one passed. ≤ 3 rounds; still failing → stop,
report which point agents do not follow and why, ask whether to land it.

A `when` line reworded after a case failed is tuned to that case → the re-run
adds one new `governed` case, written before the edit.

## Revising a recipe that has the file

Its cases are the regression suite. First add the observed failure as a `trap`
and run `with` on the CURRENT text: fails → tune; passes → the failure is not
the recipe's text (not listed? not looked up?), say so and do not edit. After
the edit run all cases. Point removed or changed → its cases change with it.
