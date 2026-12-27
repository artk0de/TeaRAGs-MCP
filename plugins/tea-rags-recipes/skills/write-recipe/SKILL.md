---
name: write-recipe
description: >-
  Use when a project rule for writing code must be recorded or changed as a
  recipe — a markdown file under `recipes/` that `find_recipe` answers with.
  Triggers on "write a recipe", "add a recipe for X", "make this a project rule
  for agents", "agents keep doing X wrong, record how to do it", "update the X
  recipe", "add when_on_review", "recipe fails validation", "напиши рецепт",
  "добавь рецепт", "оформи это правилом для агентов", "обнови рецепт". NOT
  finding which rules to record (→ tea-rags-recipes:harvest-recipes), NOT
  checking many recipes for staleness / duplicates (→
  tea-rags-recipes:audit-recipes), NOT looking a recipe up (→ find_recipe), NOT
  writing the code itself (→ tea-rags:data-driven-generation), NOT declaring /
  changing a collection (→ tea-rags:collections), NOT general docs.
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

**One recipe per pass. Nothing lands under `recipes/` before Steps 3, 4 AND 5
are done on the draft.** Several rules asked → list them, write first, ask which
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
rewrite the whole file. Adding `when_on_review` to a recipe without it needs no
failure: Steps 3 and 6, of Step 5 the `review` cases, nothing else edited.

## Step 2 — Draft, outside the tree

Write to `<new temp dir>/recipes/<slug>.md`:

```markdown
---
when:
  - <circumstance in which the rule is obligatory, known before any code exists>
  - <another circumstance, or the same one in other words>
  - …five lines, by kind of rule: below
when_on_review:
  - <the diff adds | changes | removes …, whenever a reviewer must check the
    rule>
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

### Three conditions, three moments

| Field            | Read by                   | Known at that moment | Write there                               |
| ---------------- | ------------------------- | -------------------- | ----------------------------------------- |
| `when`           | the author, before coding | the ticket           | the circumstance in ticket words          |
| `when_on_review` | the reviewer              | the diff             | the circumstance as the diff shows it     |
| `triggers`       | a program, on added lines | the text of the code | the mistake's own spelling, if it has one |

One rule ("ask the liveness helper, never read every error as a dead process")
in all three:

- `when`: `decide whether a background server must be started again`
- `when_on_review`: `the diff adds a check whether a process is alive`
- `triggers`: `process.kill(pid, 0)`, with `check`: `isPidAlive(`

Choose, in this order:

1. Author can act on the rule while coding → `when` AND `when_on_review`. The
   default; in doubt, this.
2. Only the finished change can be judged (what one diff mixes, whether its
   parts agree) → `when_on_review` without `when` = review-only recipe. No
   lookup before an edit returns it.
3. Mistake has its own spelling → `triggers` on top, never instead: a trigger
   sees one spelling, the reviewer every other form of the mistake.
4. Circumstance leaves no trace in a diff (load, production data) → name the
   code change it starts with. None → leave `when_on_review` out, reason in the
   report.

`when_on_review` = 1–5 lines, one per distinct circumstance, no padding to five:
nothing is ranked by them. Form:
`the diff <adds | changes | removes | renames> <concrete thing>`.

| A line                                               | Good                                                           | Bad                                                            |
| ---------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------- |
| is decidable from the diff alone: no run, no history | `the diff edits or renames an existing migration file`         | `a migration that has already run somewhere is edited`         |
| says when to CHECK, never what is wrong              | `the diff adds a table with a file path column`                | `the diff adds a table that keeps rows of deleted files`       |
| names a concrete thing added, changed or removed     | `the diff adds a setting that code in a worker reads`          | `the diff touches worker code`                                 |
| is true of code that follows the rule AND breaks it  | `the diff adds or changes the ON clause of a LEFT JOIN`        | `the diff puts a condition on the left table into ON`          |
| is narrower than `paths`                             | `the diff adds a step to the resolver chain or reorders steps` | `the diff changes a resolver`, with `paths` = `**/resolver/**` |

Test each line on three diffs: one follows the rule, one breaks it → true of
both; one in the same area the rule does not concern → false. Never copy a
`when` line: a defect seen from outside is not in the diff, and a COMPONENT
event ("a service gets more behaviour") is true of the whole area → name the
part this rule is about
(`the diff adds or renames a public method of a service`).

**Formal language — mandatory.** `what`, title and body: the most formal
technical English possible, however casual the request was.

- Requirement = imperative, `must` or `must not`; every condition stated; exact
  identifiers; one term per concept.
- Banned: contractions, slang, idiom, metaphor, jokes, "you" / "we", hedges
  ("usually", "try to", "should"), filler and judgement ("just", "simply",
  "nasty").
- `when` alone is exempt: it is matched against task wording. SITUATION lines
  keep the words of the ticket, COMPONENT lines name plain events (below). Code,
  literals and quoted output stay verbatim.

- `when` = 5 lines (format allows 1–5): WHEN the rule must be applied, never
  how. Test per line: could the author of the task say it, who has not seen the
  code and does not know the rule exists? No → out. Decide the kind first:
  - COMPONENT = binds a kind of component whatever the change is about
    (structure, naming, decomposition, tests of a service). EVERY line = an
    event in the component's life, naming the component as its folder does. Go
    through: created · gets more behaviour · its business rules change or a bug
    in it is fixed · a step or branch is removed · restructured inside ·
    renamed, moved, split. Obligatory there → a line; not → left out, reason in
    the report. Without "created" or "gets more behaviour" only with a reason.
  - SITUATION = how to do one technical thing (retry a request, store a file per
    collection). ≥ 2 changes to make in words of a ticket, ≥ 2 defects seen from
    OUTSIDE that are a task by themselves ("orders are charged twice").

  Out in both kinds: steps of the solution ("split the operation into steps"),
  the helper's name, the architecture wanted, bad code ("one method mixes
  steps"). They belong in `what` and the body.

- COMPONENT, obligatory at EVERY such event → the plain event ("an existing
  service gets more behaviour"). A narrowed one ("a service gets a new input")
  makes agents drop the rule in all other cases: they keep a rule only when one
  of its lines is true of their change.
- COMPONENT: fewer than five circumstances → reword one, never add a symptom. A
  single line off the subject costs the rule its place: it is found by the mean
  of its lines. Neighbour rules having the same circumstances is right: they are
  all needed at once.
- SITUATION: line fits a neighbour rule equally well → reword or drop it.
- `what` = the line an agent picks by, among up to 40 rules of the same area:
  must tell THIS rule from its neighbours without the body. COMPONENT → name its
  aspect (structure, naming, errors).
- Body: rule, ONE example, don'ts, one-sentence why, how to verify. Shorter
  wins; most fit in 40 lines.
- Rule needs something that may be missing (no tests, no helper in that
  language) → say what to do then, in one line.
- `triggers` = the MISTAKE's own spelling (`process.kill(pid, 0)`), ≥ 3 chars,
  from real code; `check` = the helper as a correct call site writes it
  (`isPidAlive(`). Trigger on an added line + no `check` in that file = the
  agent is stopped once at the end of its turn, so a false hit costs a turn.
  Plain substring: comments and imports match too. Mistake structural (place,
  order, something missing) or spelled like ordinary code → drop both,
  `when_on_review` brings the rule to the review; most recipes have no trigger.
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
that breaks it. Reread each `when_on_review` line against its three diffs. The
validator checks neither.

`tea-rags recipes validate <draft path>` → exit 0. Exit 1 prints field + reason
→ fix that field, run again. Never judge the format by eye. `--json` holds no
`whenOnReview` although you wrote the field, or a review-only draft fails on
`when` → installed tea-rags is too old for it: say so, keep the field.
`warning: paths: "<glob>" matches no file` → mistyped or moved: fix it; code not
written yet: keep it, say so.

## Step 4 — Overlap

`find_recipe(intent: <when line>)` for EACH `when` line, no `relativePath` (a
twin may sit in another area). COMPONENT → also once with `intent: <what>`: its
`when` lines are shared by design and tell nothing about twins. Review-only
recipes answer no intent → every draft, once:
`find_recipe(mode: "review", relativePath: <file of the area>)`, read each
`what`; a review-only draft → also `intent: <what>`. A twin = the same RULE,
never the same circumstance. Read its body
(`find_symbol(relativePath: <its path>)`) and name the point it lacks; other
wording, more examples or a longer body is no missing point:

| Answer                                      | Do                                                                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| another recipe states every point asked for | discard draft, edit NOTHING, stop: print `RULE EXISTS: <path> — <its what>` + `nothing written`    |
| another recipe, same rule, a point missing  | discard draft, copy THAT file into the temp dir, add the missing point only, back to Step 3        |
| other rule, same circumstance, both needed  | keep both files; each `what` names its own aspect; rules that contradict → settle it with the user |
| two rules, near situations                  | keep both; each `what` names its own side of the boundary                                          |
| the recipe being revised                    | expected                                                                                           |
| `none`                                      | keep; `tags` in the answer → prefer them over a new synonym, tags changed → Step 3 again           |
| `reason: noRecipeCollections` / tool absent | read `what` of files already under `recipes/` by hand; same rule → revise it                       |

## Step 5 — Eval cases: prove it, tune it

Read `references/evals.md`, then: `<slug>.evals.json` beside the draft with
cases covering EVERY point of the rule → fresh subagents per its "Run", without
and with the recipe → grade → fix the one line behind each failure → re-run the
failed cases, ≤ 3 rounds. The recipe lands when `with` passes all.

Skip only for: wording that changes no point (typo, link), or the user says so →
`EVALS skipped: <reason>`. No subagents → file written,
`EVALS written, not run`. Never report an unrun case as passed.

## Step 6 — Place, index

1. Move the validated draft, its `.evals.json` with it, to
   `recipes/<topic>/<slug>.md` — the ONE `recipes/` directory at the project
   root, never beside the code. Topic = an existing subdirectory that fits
   (`ls recipes`), else a new one named by domain. Collection declared with
   another `include` → the directory that names. Revised → its old path.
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
   `PROBE <task> → listed: <yes | no>, I would pick: <this, others too | others | none>`.
   Governed task not listed or this not picked → fix `when` / `what`; near task
   picks this → narrow `what`. Then index again. COMPONENT → the 2 governed
   tasks = one that creates the component, one that extends it, told by their
   subject alone; the neighbour COMPONENT rules must be in the same list,
   missing one → name it in the report. Has `when_on_review` →
   `find_recipe(mode: "review", relativePath: <file of the area>)`, print
   `PROBE review <file> → listed: <yes | no>`; review-only → this probe alone.

Report, review-only recipe → FIRST line, copied, before "created":
`REVIEW-ONLY <path> — no lookup before an edit returns it, only a review does`

Then, every recipe: `EVALS with <n>/<m>, without <k>/<m>, rounds <r>` + what was
tuned, path, kind (COMPONENT / SITUATION / review-only), circumstances left out
and why, the `when_on_review` lines or why there are none, `what`, area, new or
revised, indexed or not, the `PROBE` lines (not indexed →
`PROBE owed after merge`).

## Do NOT

- Write into `recipes/` "to validate it there" — an index run may pick it up.
- Add a second recipe for a rule that has one, "slightly different" included.
- Put two rules in one file, or a changelog / README under `recipes/` (parsed as
  a recipe, rejected). `<slug>.evals.json` is the only companion file.
- Turn a SITUATION rule into a COMPONENT one to have it listed more often: an
  area of up to 40 rules is listed whole anyway, and in a more crowded one only
  12 COMPONENT rules have a sure place.
- Give one recipe more `when` lines than its neighbours: best line scores, so it
  wins on count, not fit. Neighbours still at three → print
  `neighbours at <n> lines — raise them all to 5`, raise only when asked.
- Hand-edit `.tea-rags/collections.yml`.
