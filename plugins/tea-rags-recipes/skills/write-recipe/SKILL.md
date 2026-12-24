---
name: write-recipe
description: >-
  Use when a project rule for writing code must be recorded or changed as a
  recipe — a markdown file under `recipes/` that `find_recipe` answers with.
  Triggers on "write a recipe", "add a recipe for X", "make this a project rule
  for agents", "agents keep doing X wrong, record how to do it", "update the X
  recipe", "recipe fails validation", "напиши рецепт", "добавь рецепт", "оформи
  это правилом для агентов", "обнови рецепт". NOT finding which rules to record
  (→ tea-rags-recipes:harvest-recipes), NOT checking many recipes for staleness
  / duplicates (→ tea-rags-recipes:audit-recipes), NOT looking a recipe up (→
  find_recipe), NOT writing the code itself (→ tea-rags:data-driven-generation),
  NOT declaring / changing a collection (→ tea-rags:collections), NOT general
  docs.
codex-description: >-
  Use when a project rule for writing code must be recorded or changed as a
  recipe (markdown under recipes/). Triggers "write a recipe", "agents keep
  doing X wrong, record it", "recipe fails validation", "напиши рецепт", "обнови
  рецепт". NOT finding rules to record ($harvest-recipes), NOT auditing present
  recipes ($audit-recipes), NOT looking one up (find_recipe), NOT writing code
  ($data-driven-generation).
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

Revising → `find_symbol(relativePath: <recipe file>)` too. Small edit, one
observed failure behind it (rule not found / not picked / not followed); never
rewrite the whole file.

## Step 2 — Draft, outside the tree

Write to `<new temp dir>/recipes/<slug>.md`:

```markdown
---
when:
  - <change to make, in words of a task, before the solution is known>
  - <the same change, other words>
  - <trouble seen when the rule is broken>
  - <another trouble, everyday words>
  - <one more wording of either kind>
what: <the rule in one sentence, naming the helper; the main thing not to do>
triggers:
  - "<code literal whose appearance in a diff suggests the recipe>"
check: "<code literal proving it was followed>"
tags: [<existing tag first>]
mode: <create | edit>
paths:
  - "<glob of the area>"
---

# <Title>

<steps, helper + import path, example from Step 1, don'ts, how to verify>
```

**Formal language — mandatory.** `what`, title and body: the most formal
technical English possible, however casual the request was.

- Requirement = imperative, `must` or `must not`; every condition stated; exact
  identifiers; one term per concept.
- Banned: contractions, slang, idiom, metaphor, jokes, "you" / "we", hedges
  ("usually", "try to", "should"), filler and judgement ("just", "simply",
  "nasty").
- `when` alone is exempt: it is matched against task wording, so it keeps the
  words of the ticket. Code, literals and quoted output stay verbatim.

- `when` = 5 lines (format allows 1–5), each another wording of the SAME
  situation: ≥ 2 changes to make, ≥ 2 troubles seen. Real ticket / chat wording
  first, invented last. Helper name belongs in `what`, not here. Line fits a
  neighbour rule equally well → reword or drop it.
- `what` = the line an agent picks by, among ~10 rules of the same area: must
  tell THIS rule from its neighbours without the body.
- Body: rule, ONE example, don'ts, one-sentence why, how to verify. Shorter
  wins; most fit in 40 lines.
- Rule needs something that may be missing (no tests, no helper in that
  language) → say what to do then, in one line.
- `triggers` = the MISTAKE's own spelling (`process.kill(pid, 0)`), ≥ 3 chars,
  from real code; `check` = the helper as a correct call site writes it
  (`isPidAlive(`). Trigger on an added line + no `check` in that file = the
  agent is stopped once at the end of its turn, so a false hit costs a turn.
  Plain substring: comments and imports match too. Mistake structural (place,
  order, something missing) or spelled like ordinary code → drop both; most
  recipes have none.
- Plain string first. Only a name varies (`process.kill(record.pid, 0)`) →
  `- regex: 'process\.kill\([^,]+, 0\)'`, single-quoted. `check` stays plain.
- Trigger drafted → look at what it already hits: Grep tool, the trigger over
  the area. Most hits legal → longer literal, or drop both.
- `mode` = the ONLY kind of change the rule makes sense for: `create` = adding a
  new file, `edit` = changing an existing one (a new function in it, a rename
  too). Makes sense for both, or unsure → drop the key. A wrong `mode` hides the
  recipe from half its tasks.
- `paths` = the files the rule governs, always written; rule for the whole
  project → drop the key. The file's own location never sets the area.
- Tags: reuse Step 1 tags, new one only for a new concept.
- File ≤ 150 lines, ≤ 9000 chars. English (default model is English-only).

## Step 3 — Validate

Reread `what`, title, body against **Formal language**; rewrite each sentence
that breaks it. The validator does not check language.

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
| two rules, one situation, both needed       | merge into ONE file with one joint example; "X beats Y" notes do not work                          |
| two rules, near situations                  | keep both; each `what` names its own side of the boundary                                          |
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
5. Indexed → probe with words NOT in the file: 2 tasks the rule governs, 1 near
   task it does not →
   `find_recipe(intent: <task>, relativePath: <file of the area>)` each (recipe
   has `mode` → pass the same `mode`). Print
   `PROBE <task> → listed: <yes | no>, I would pick: <this | other | none>`.
   Governed task not listed or another picked → fix `when` / `what`; near task
   picks this → narrow `what`. Then index again.

Report: path, `what`, area, new or revised, indexed or not, the three `PROBE`
lines (not indexed → `PROBE owed after merge`).

## Do NOT

- Write into `recipes/` "to validate it there" — an index run may pick it up.
- Add a second recipe beside a `confident` hit, "slightly different" included.
- Put two situations in one file, or a changelog / README under `recipes/`
  (parsed as a recipe, rejected).
- Give one recipe more `when` lines than its neighbours: best line scores, so it
  wins on count, not fit. Neighbours still at three → print
  `neighbours at <n> lines — raise them all to 5`, raise only when asked.
- Hand-edit `.tea-rags/collections.yml`.
