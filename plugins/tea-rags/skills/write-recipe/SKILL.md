---
name: write-recipe
description: >-
  Use when a project rule for writing code must be recorded or changed as a
  recipe — a markdown file under `recipes/` that `find_recipe` answers with.
  Triggers on "write a recipe", "add a recipe for X", "make this a project rule
  for agents", "agents keep doing X wrong, record how to do it", "update the X
  recipe", "recipe fails validation", "напиши рецепт", "добавь рецепт", "оформи
  это правилом для агентов", "обнови рецепт". NOT looking a recipe up (→
  find_recipe), NOT writing the code itself (→ data-driven-generation), NOT
  declaring / changing a collection (→ tea-rags:collections), NOT general docs.
codex-description: >-
  Use when a project rule for writing code must be recorded or changed as a
  recipe (markdown under recipes/). Triggers "write a recipe", "add a recipe for
  X", "agents keep doing X wrong, record it", "recipe fails validation", "напиши
  рецепт", "обнови рецепт". NOT looking a recipe up (find_recipe), NOT writing
  the code ($data-driven-generation), NOT declaring a collection ($collections),
  NOT general docs.
argument-hint: "[situation or rule] [area path]"
---

# Write a recipe

Recipe = one markdown file = one project rule for one situation. Frontmatter
indexed + shown first; body read when the recipe applies.

**One recipe per pass. Nothing lands under `recipes/` before Step 3 AND Step 4
pass on the draft.** Several rules asked → list them, write first, ask which
next.

Every tea-rags call: `project=<alias>` + `path=<your working directory>`.

## Step 1 — Canonical helper + proven example

- Helper named → `find_symbol(symbol: <helper>)`; not named → ONE
  `semantic_search(query: "<what the rule does>", rerank: "proven", limit: 5)`.
- Real use → `get_callers(symbolId: <helper id>)`, one caller's body.
- Rule forbids something, no helper → example of right code only.
- Two competing helpers → show both, ask which is canonical. Never pick alone.
- Keep tags seen: `recipes.tags` on `find_symbol` answers.

Revising → `find_symbol(relativePath: <recipe file>)` too.

## Step 2 — Draft, outside the tree

Write to `<new temp dir>/recipes/<slug>.md`:

```markdown
---
when:
  - <situation in words of a task, before the solution is known>
what: <the rule in one sentence, naming the helper>
triggers:
  - "<code literal whose appearance in a diff suggests the recipe>"
check: "<code literal proving it was followed>"
tags: [<existing tag first>]
strength: <must | should>
paths:
  - "<glob of the area>"
---

# <Title>

<steps, helper + import path, example from Step 1, don'ts, how to verify>
```

- `when` 1–5 lines, each another wording of the SAME situation; helper name
  belongs in `what`, not here.
- `triggers` literals ≥ 3 chars, taken from real code; `check` only with
  `triggers`. No honest literal → drop both.
- `strength: must` = breaking it is a defect; else `should` (default).
- `paths` = the files the rule governs, always written; rule for the whole
  project → drop the key. The file's own location never sets the area.
- Tags: reuse Step 1 tags, new one only for a new concept.
- File ≤ 150 lines, ≤ 9000 chars. English (default model is English-only).

## Step 3 — Validate

`tea-rags recipes validate <draft path>` → exit 0. Exit 1 prints field + reason
→ fix that field, run again. Never judge the format by eye.
`warning: paths: "<glob>" matches no file` → mistyped or moved: fix it; code not
written yet: keep it, say so.

## Step 4 — Overlap

`find_recipe(intent: <when line>)` for EACH `when` line, no `relativePath` (a
twin may sit in another area):

| Answer                                      | Do                                                                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `confident`, another recipe                 | revise THAT recipe: discard draft, copy its file into the temp dir, merge the rule, back to Step 3 |
| `possible`                                  | compare its `what`: same rule → as `confident`; else keep the draft                                |
| the recipe being revised                    | expected                                                                                           |
| `none`                                      | keep; `tags` in the answer → prefer them over a new synonym, tags changed → Step 3 again           |
| `reason: noRecipeCollections` / tool absent | read `what` of files already under `recipes/` by hand; same rule → revise it                       |

## Step 5 — Place, index

1. Move the validated draft to `recipes/<topic>/<slug>.md` — the ONE `recipes/`
   directory at the project root, never beside the code. Topic = an existing
   subdirectory that fits (`ls recipes`), else a new one named by domain.
   Collection declared with another `include` → the directory that names.
   Revised → its old path.
2. No collection of type `recipes` (`tea-rags collections list <alias> --json`)
   → `tea-rags:collections` declares it and indexes; done, skip 3.
3. Incremental index: `index_codebase(project=<alias>)`, no `--force`. Subagent
   or linked worktree → no index; print
   `recipe written, not indexed — index after merge`.
4. Result lists rejected files → yours among them → Step 3.

Report: path, `what`, area, new or revised, indexed or not.

## Do NOT

- Write into `recipes/` "to validate it there" — an index run may pick it up.
- Add a second recipe beside a `confident` hit, "slightly different" included.
- Put two situations in one file, or a changelog / README under `recipes/`
  (parsed as a recipe, rejected).
- Hand-edit `.tea-rags/collections.yml`.
