# Recipes on Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development through the
> `dinopowers:executing-plans` wrapper. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** A reviewer gets the project recipes a diff has to be checked against,
and leaves comments a person can read without opening the code.

**Architecture:** Recipes gain an optional `when_on_review` field. One selector
in `domains/explore/recipes` picks the recipes for a set of changed files;
`find_recipe(mode: "review")` and the `recipeReview` section of `review_changes`
both answer from it. The skills carry the reading and writing side.

**Tech Stack:** TypeScript, Zod, picomatch, Qdrant payload scroll, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-27-recipes-on-review-design.md`

## Global Constraints

- `when_on_review`: 1–5 single-line entries. A recipe needs `when` or
  `when_on_review`.
- Payload key `whenOnReview`, absent when not declared; a review-only recipe has
  `when: []`.
- `whenOnReview` never enters `embeddingText`. A review-only recipe embeds
  `what`.
- Answers of `find_recipe` for `create`, `edit` and tags do not change, and
  neither does the `recipeTriggers` section.
- Existing tests are moved, never rewritten. No eslint-disable, no
  `--no-verify`.
- Plugin edits go to `plugins/**` only, then `npm run gen:plugins`.
- No reindex, no `npm link`, no `npm run test:coverage` on the branch.

## Impact signals

| File                                             | commits | fanIn | transitive | owner   |
| ------------------------------------------------ | ------- | ----- | ---------- | ------- |
| `contracts/types/recipe.ts`                      | 7       | 20    | 1394       | artk0de |
| `api/public/dto/review.ts`                       | 31      | 20    | 157        | artk0de |
| `ops/review-sections/review-section-provider.ts` | 25      | 11    | 60         | artk0de |
| `ops/review-changes-ops.ts`                      | 37      | 3     | 50         | artk0de |

Both hubs change by addition only. Contract, DTO and ops changed together in
`hyp8y.4`, `.6` and `.9`, so Tasks 1–3 go to one implementer in this order.

## Review Focus

- A review-only recipe in the index: a `create`, `edit` or tag lookup must not
  return it, and the calibration of the others must stay the same.
- `find_recipe(mode: "review")` without `relativePath`: a typed parameter error.
- A list in `relativePath` outside review mode: a typed parameter error.
- A project whose recipes have no `when_on_review` yet: `none` plus the count,
  never an answer that reads as "nothing to check".
- A diff that only deletes files: no rows and no error.

## Task 1: Recipe format and calibration

**Files:**

- Modify: `src/core/contracts/types/recipe.ts`,
  `src/core/domains/ingest/pipeline/chunker/recipe/recipe-format.ts`,
  `src/core/domains/ingest/infra/recipe-stats-builder.ts`
- Test:
  `tests/core/domains/ingest/pipeline/chunker/recipe/recipe-format.test.ts`, the
  existing test file of `RecipeStatsBuilder`

**Interfaces:**

- Produces: `RecipePayload.whenOnReview?: string[]`;
  `RecipeLookupMode = RecipeMode | "review"`.

- [ ] Failing tests, format: the field is read into `whenOnReview`; absent field
      → no key; 6 lines rejected; a multi-line entry rejected; neither `when`
      nor `when_on_review` rejected with a reason naming both; review-only →
      `when: []` and `embeddingText === what`; adding `when_on_review` leaves
      `embeddingText` unchanged.
- [ ] Failing tests, stats: with a review-only recipe added, `calibration`,
      `whenVectors` and the digest equal those without it; its tags are absent
      from `areaTags`; it does not count toward `MIN_CALIBRATED_RECIPES`.
- [ ] Implement. A present but empty `when` stays an error.
- [ ] Run both test files → PASS. Commit
      `feat(contracts): let a recipe say when a reviewer must check it (hyp8y)`.

## Task 2: Selector and `find_recipe(mode: "review")`

**Files:**

- Create: `src/core/domains/explore/recipes/recipe-review.ts`
- Modify: `src/core/domains/explore/recipes/index.ts`,
  `src/core/api/internal/ops/recipe-ops.ts`,
  `src/core/api/public/dto/recipe.ts`, `src/core/api/tools/find-recipe.ts`,
  `src/core/api/tools/output-schemas.ts` if it mirrors the answer
- Test: `tests/core/domains/explore/recipes/recipe-review.test.ts`,
  `tests/core/api/internal/ops/recipe-ops.test.ts`

**Interfaces:**

- Consumes: Task 1 types, `recipeCoversPath`, `recipeFitsMode`,
  `recipeAreaDepth`, `readPayloadRecipes`.
- Produces:

```ts
export interface ReviewedFile {
  relativePath: string;
  /** Absent when unknown: rules out nothing. */
  mode?: RecipeMode;
}
export interface RecipesForReview<T> {
  selected: { recipe: T; files: string[] }[];
  withoutReviewCondition: number;
}
export function selectRecipesForReview<
  T extends { relativePath: string; recipe: RecipePayload },
>(recipes: readonly T[], files: readonly ReviewedFile[]): RecipesForReview<T>;
```

- `FindRecipeRequest.relativePath?: string | string[]`,
  `mode?: RecipeLookupMode`; `RecipeAnswer` gains `whenOnReview?`, `files?`,
  `mode?`; `FindRecipeResult` gains `withoutReviewCondition?`.

- [ ] Failing selector tests: narrowest area first, then path; `files` lists
      only covered files; a `create` recipe is skipped for an `edit` file and
      kept for a file of unknown mode; the count holds covering recipes only.
- [ ] Failing ops tests: the lines of Review Focus above; a list of two files; a
      file absent from the tree still matches; `tag` narrows; `limit` cuts; no
      embedding call is made; no miss is recorded.
- [ ] Implement as a separate method that `findRecipe` branches into early. Do
      not grow the body of `findRecipe`.
- [ ] Tool description: one sentence for review mode; the `mode`, `intent` and
      `relativePath` hints state what changes in review. Keep each ≤ 20 words.
- [ ] Run the affected tests and the tool schema tests → PASS. Commit
      `feat(api): list the recipes a review must check in find_recipe (hyp8y)`.

## Task 3: `recipeReview` section of `review_changes`

**Files:**

- Create: `src/core/api/internal/ops/review-sections/recipe-review-section.ts`
- Modify: `src/core/api/internal/ops/review-sections/index.ts`,
  `src/core/api/internal/ops/review-sections/recipe-triggers-section.ts` (share
  the collection reading), `src/core/api/public/dto/review.ts`,
  `src/core/api/tools/review-changes.ts`, `src/core/api/tools/output-schemas.ts`
- Test:
  `tests/core/api/internal/ops/review-sections/recipe-review-section.test.ts`,
  `tests/core/api/internal/ops/review-changes-recipes.test.ts`

**Interfaces:**

- Consumes: `selectRecipesForReview` (Task 2).
- Produces: section id `recipeReview`; payload
  `{ rows: RecipeReviewRow[]; withoutReviewCondition: number }`, where
  `RecipeReviewRow = { recipe, what, whenOnReview, files }`.

- [ ] Failing tests: a row per recipe over several files; an added file counts
      as `create`, a moved one as `edit`; deleted files and recipe files
      themselves are skipped; no recipes collection → `built: false` with the
      reason `recipeTriggers` gives; in the default set only with a recipes
      collection; `recipeTriggers` answers stay as they were.
- [ ] Move the reading of recipe collections and its gaps into one helper both
      sections use. One review reads each collection once.
- [ ] Implement, register, extend the DTO and the schema.
- [ ] Run the affected tests → PASS. Commit
      `feat(api): add the recipeReview section to review_changes (hyp8y)`.

## Task 4: `write-recipe`, `audit-recipes`, `harvest-recipes`

**Files:** `plugins/tea-rags-recipes/skills/**`,
`plugins/tea-rags-recipes/README.md`,
`plugins/tea-rags-recipes/.claude-plugin/plugin.json`

- [ ] `write-recipe` tells how to choose between the three conditions:

  | Field            | Read by                   | Known at that moment | Write there                               |
  | ---------------- | ------------------------- | -------------------- | ----------------------------------------- |
  | `when`           | the author, before coding | the ticket           | the circumstance in ticket words          |
  | `when_on_review` | the reviewer              | the diff             | the circumstance as the diff shows it     |
  | `triggers`       | a program, on added lines | the text of the code | the mistake's own spelling, if it has one |

- [ ] Rules for a `when_on_review` line, each with one good and one bad example:
      it is decidable from the diff alone; it says when to check, never what is
      wrong; it names an addition, change or removal of a concrete thing; it
      holds for code that follows the rule as well as for code that breaks it;
      it is narrower than the area (`the diff changes a resolver` under
      `domains/language/**/resolver/**` adds nothing).
- [ ] When to write a review-only recipe: the author cannot act on the rule
      while coding, only the finished change can be judged. Otherwise both
      fields.
- [ ] The draft template, the validation and overlap steps and
      `references/evals.md` cover the field. A review case = a diff that breaks
      the rule, a diff that keeps it and a diff the rule does not concern.
- [ ] `audit-recipes` reports recipes without `when_on_review`;
      `harvest-recipes` proposes it. Bump the plugin version.

## Task 5: `mr-review` and the review guide

**Files:** `plugins/tea-rags/skills/mr-review/SKILL.md`, its
`references/delivery-contract.md`, `plugins/tea-rags/rules/guides/review.md`,
`plugins/tea-rags/.claude-plugin/plugin.json`

- [ ] Comment body, signature and limits exactly as in the spec, section "Shape
      of a review comment". Every older rule that contradicts it goes: three
      free sentences, `🤖 tea-rags mr-review agent`, prefix on minor only.
- [ ] `recipeReview` handling per the spec, section "What the reviewer does".
      External MR → `find_recipe(mode: "review", relativePath: [<files>])`.
- [ ] `must` / `should` leave the severity rule.
- [ ] The guide gets a `recipeReview` section beside `recipeTriggers`. Bump the
      plugin version.

## Task 6: Docs, evals, landing

- [ ] `website/docs/usage/advanced/recipes.md`, `mcp-tools.md` and
      `website/docs/api/tools.md` describe the field, the mode and the section.
- [ ] `npm run gen:plugins`, `npm run build`, `tsc`, eslint, affected tests.
- [ ] Add eval cases to `.claude-plugin/.benchmarks/`: a recipe violation found
      through `recipeReview`; a control diff no recipe concerns; the comment
      shape and signature; `write-recipe` choosing the right field. Run them
      once per case on Claude.
- [ ] The 10-diff comparison and the pass over existing recipes stay separate
      beads. Both wait for the owner's command.
