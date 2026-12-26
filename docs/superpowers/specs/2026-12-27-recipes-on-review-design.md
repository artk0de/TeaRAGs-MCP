# Recipes on review: design

Status: approved by the owner on 2026-12-27. Epic: `tea-rags-mcp-hyp8y`.

## Why

A reviewer must be able to check a change against the project's recipes. Today
only `triggers` reach a review, and 80 of the 123 recipes have none:
`write-recipe` tells authors to leave `triggers` out when a mistake is
structural, is an omission, or is spelled like ordinary code. Those rules need
an agent that reads the diff, and the agent must first learn which of them to
check.

`when` cannot tell it. Its lines hold the words of a ticket, known before any
code exists, and many describe symptoms ("the second index run gives answers
from the first") that a diff does not show.

Area alone is too wide to read whole. Over the last 300 commits touching `src`,
`paths` + `mode` select this many recipes per commit:

| Recipes            | p50 | p90 | max |
| ------------------ | --- | --- | --- |
| all                | 37  | 54  | 76  |
| without `triggers` | 20  | 32  | 50  |

One-line conditions for that many recipes are affordable; their bodies are not.

## Goals

- A recipe states when a reviewer must check it.
- A recipe may exist for review only.
- One call lists the recipes to check for a diff, or for a list of files whose
  code is not in the local tree (an external MR).
- An answer never reads as "all clear" while covering recipes were not listed.

## Non-goals

- The server does not judge compliance. The agent does.
- No embedding or ranking by meaning in review mode.
- `triggers`, `check` and the end-of-turn hook keep their behaviour.
- The answers of `find_recipe` for `create` and `edit` do not change.

## Approaches

1. **Field `when_on_review` in the same recipe. Chosen by the owner.** One
   source per rule, two conditions: one for the author, one for the reviewer.
2. **Separate recipes for all review.** Simpler format, but a rule that binds
   both author and reviewer is written twice, and the copies diverge.
3. **Show `when` to the reviewer.** No new field, but symptom lines cannot be
   decided from a diff.

## Format

```yaml
when_on_review:
  - the diff adds a cg_* table
  - the diff adds a new source of rows to an existing cg_* table
```

- 1–5 lines, each a circumstance visible in the diff. It says when to CHECK the
  rule, never what the violation looks like. Compliance is judged against `what`
  and the body.
- Optional. `when` becomes optional too, but a recipe needs at least one of the
  two.
- `when_on_review` without `when` = a review-only recipe.
- Payload key: `whenOnReview`, absent when not declared. Existing points stay
  valid, so there is no migration.

## `find_recipe(mode: "review")`

Request: `relativePath`, one path or a list. A list is accepted in review mode
only. `tag` still narrows the answer. `intent` is not needed and not used.

Selection: the area covers at least one given path, and `whenOnReview` exists.
Both `create` and `edit` recipes are listed, because the state of a file in an
external MR is unknown. A row carries the recipe's own `mode` so the agent can
drop it.

Answer: every selected recipe, the narrowest area first, then by path. No
default limit.

```json
{
  "match": "possible",
  "recipes": [
    {
      "relativePath": "recipes/trajectory/codegraph/remove-rows-of-deleted-code.md",
      "what": "…",
      "whenOnReview": ["the diff adds a cg_* table"],
      "files": ["src/…"]
    }
  ],
  "withoutReviewCondition": 12
}
```

`withoutReviewCondition` counts the covering recipes that have no
`whenOnReview`. It is present on `match: "none"` as well. A review lookup is
never recorded as a recipe miss.

`mode` in frontmatter stays `create | edit | all`. The lookup mode is a wider
type of its own (`RecipeLookupMode`).

## `review_changes`, section `recipeReview`

The same selection over the changed files of the diff, with two differences: a
file's `create` / `edit` is known, so recipes of the other kind are withheld;
and it takes one call for the whole diff. Rows have the shape above, and the
section carries `withoutReviewCondition`.

It is a separate section, not more rows in `recipeTriggers`: the end-of-turn
hook requests `recipeTriggers` by name, and a condition row there would cost the
agent a turn on almost every change. It is in the default set under the same
rule as `recipeTriggers` (the project has a recipes collection).

Both entry points use one selector in `domains/explore/recipes`.

## What the reviewer does

1. Read the conditions; keep every recipe with one true line.
2. Read the kept recipes in one `find_symbol(symbols: […])`.
3. State a verdict for each: followed, violated or not applicable. Violated → a
   comment whose fix is the recipe's `what`.

`mr-review` takes this from `review_changes` for a local branch and from
`find_recipe(mode: "review")` for an external MR. Its current severity rule
reads `must` / `should`, which the format does not have; severity follows the
skill's general scale instead.

## Shape of a review comment

A person must understand the comment without opening the code; the code is there
to confirm it. `Now` carries a link to the place and, when the violation fits in
about six lines, those lines. It replaces the free-form body of
`delivery-contract.md`:

````text
**[major] Deleted code leaves rows in the new table**

**Now:** when a file is deleted, its rows stay in `cg_routes`
([route-store.ts:42](<permalink>)):

```ts
await this.db.run("DELETE FROM cg_symbols WHERE rel_path = ?", [path]);
```

**Why it matters:** search keeps returning routes that no longer exist.

**Suggestion:** delete the rows together with the file, as `cg_edges` does.

Rule: `recipes/trajectory/codegraph/remove-rows-of-deleted-code.md`

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
````

- Code appears in `Now` only and shows the current problem, copied verbatim from
  the reviewed revision. `Suggestion` stays prose.
- The link is a permalink to the head commit of the MR. A local review writes
  `path:line`. Code outside the diff that takes part in the problem (a second
  caller, the rule's correct example) gets a link, not a second fragment.
- The sentence of `Now` must stand without the fragment.
- Title: severity, then the problem itself in one line. Both severities are
  labelled; `[major]` blocks the merge, `[minor]` does not.
- `Now` describes the violation as behaviour the reader can picture, never as "X
  violates rule Y". `Suggestion` names one concrete action.
- One sentence per part. One point per comment. About the code, never about its
  author.
- `Rule` only for a finding that comes from a recipe, and only when the recipe
  file is tracked in the reviewed repository.
- The part labels follow the language of the comment.
- The signature is the last line of every comment and of the summary. It
  replaces `🤖 tea-rags mr-review agent` and is the only place the product is
  named.
- The existing limits stay: 8 comments, 5 of them major, no internal signal
  names, no comment without a suggestion.

Evidence. Google's reviewer guide asks for the reason and for a severity label
(read through a search summary, the page itself did not load). Conventional
Comments puts label and subject first. A study of about 53k agent comments
(arXiv 2607.21997) finds that comments citing a rule are acted on slightly more
often (OR 1.14) and longer ones slightly less (0.93 per log-length unit). It
also finds inline code suggestions to be the strongest predictor (OR 1.62; 75.5%
against 64.6%). Here the fragment shows the problem, not the fix, so that result
does not carry over directly.

The `must` / `should` references leave the review skills. Both edits are made in
`plugins/**`, the generated packages follow, and the change passes the
behavioral eval gate of `AGENTS.md`.

## Review-only recipes elsewhere

- `create`, `edit` and tag lookups do not return them.
- Calibration skips them. Otherwise a recipe without `when` lines would still
  add its document score to the null distribution and move the thresholds of the
  others.
- Their tags stay out of the tag line on read answers, which sends agents to a
  lookup that would not return them.
- They still need a vector for their point: `what` is embedded.
- `whenOnReview` never enters the embedding of any recipe, so adding the field
  does not move an existing recipe's score.

## Skills and docs

- `write-recipe`: how to write `when_on_review`, and when a recipe is
  review-only.
- `audit-recipes`, `harvest-recipes`: know the field.
- `mr-review`, `rules/guides/review.md`,
  `website/docs/usage/advanced/recipes.md` and the tool descriptions.
- Existing recipes: a separate pass adds the field, starting with the 80 that
  have no `triggers`.

## Verification

- Unit tests: format, selector, both entry points, calibration unchanged when a
  review-only recipe is added, `create` / `edit` answers unchanged.
- Agent eval, started by the owner: at most 10 diffs with seeded violations of
  rules that have no `triggers`, reviewed with and without the feature. Measure
  violations found and false comments.

## Left to the builder

- Whether data-driven-generation Step 7 requests the new section. Default: no,
  the author already chose its recipes through `find_recipe`.
- Names of the selector and of the section provider.
