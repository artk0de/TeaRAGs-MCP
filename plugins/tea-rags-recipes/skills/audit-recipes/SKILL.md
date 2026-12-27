---
name: audit-recipes
description: >-
  Use when recipes that exist must be checked: agents follow stale rules, so
  find recipes whose helper is gone or changed, whose area is empty, that repeat
  each other or cannot be found. Triggers on "audit recipes", "are the recipes
  up to date", "stale recipes", "find duplicate recipes", "clean up recipes/",
  "which recipes are dead", "проверь рецепты", "аудит рецептов", "устарели ли
  рецепты", "найди дубли рецептов", "какие рецепты удалить". NOT writing or
  fixing one known recipe (→ tea-rags-recipes:write-recipe), NOT finding rules
  to record (→ tea-rags-recipes:harvest-recipes), NOT looking a rule up (→
  find_recipe), NOT other docs (→ tea-rags:doc-audit).
codex-description: >-
  Use when present recipes must be checked: stale (helper gone or changed),
  duplicated, dead area, not findable. One verdict per recipe: KEEP, FIX, MERGE,
  RETIRE. Triggers "audit recipes", "stale recipes", "duplicate recipes",
  "проверь рецепты", "аудит рецептов". NOT fixing one known recipe
  ($write-recipe), NOT finding rules to record ($harvest-recipes), NOT other
  docs ($doc-audit).
argument-hint: "[topic folder or glob]"
---

# Audit recipes

Agents obey a recipe without checking it, so a stale one is worse than none.
Output = one verdict line per recipe. **Changes no file by itself.**

Every tea-rags call: `project=<alias>` + `path=<your working directory>`.
`<dir>` = `recipes/`, or what the collection of type `recipes` includes
(`tea-rags collections list <alias> --json`). No recipe file there → print
`NO RECIPES in <dir> — tea-rags-recipes:harvest-recipes finds candidates`, stop.

## Scope

| Asked                   | Step 1 (cheap) | Steps 2–3 (deep)                                     |
| ----------------------- | -------------- | ---------------------------------------------------- |
| topic folder / glob     | those files    | all of them, batches of 10; > 30 → first 30, below   |
| nothing / whole project | every recipe   | ≤ 30: flagged by Step 1 first, then oldest last edit |

Batch = 10 recipes; print its verdicts before the next one.

## Step 1 — Cheap checks, shell only

1. Format, dead globs, fields in one table (topic folder → its path; glob →
   filter `.path`; no `jq` → parse the same JSON with `node`):

   ```bash
   tea-rags recipes validate <dir> --json | jq -r '.results[] | [.path, .ok, ((.recipe.when // [])|length), ((.recipe.whenOnReview // [])|join(" ¦ ")), ((.recipe.triggers // [])|map(if type == "object" then "regex: " + .regex else . end)|join(" ¦ ")), (.recipe.check // ""), ((.recipe.paths // [])|join(" ")), ((.unmatchedPaths // [])|join(" ")), (.recipe.what // "\(.field): \(.reason)")] | @tsv'
   ```

   `ok` false → `FIX <field>`. Unmatched globs: all of them → code moved or
   gone, Step 2 decides; some → `FIX paths`.

2. `when` lines ≠ 5 → `FIX when`: uneven counts skew what is found. 0 with
   `whenOnReview` = review-only recipe, right as it is. No `whenOnReview` → no
   verdict: count it for the `NO REVIEW CONDITION` line; no reviewer is told to
   check that rule.
3. `check` in the area (each `paths` glob = one pathspec, `{a,b}` expanded; no
   `paths` → no pathspec):
   `git grep -lF -e '<check>' -- ':(glob)<glob>'… ':!<dir>' | wc -l`. 0 → rule
   dead or nobody follows it, Step 2 decides.
4. Area size first: `git ls-files -- ':(glob)<glob>'… | wc -l`. Under 10 files →
   no trigger verdict: one hit is already a large share. 10 or more → each
   trigger, command of item 3 (`regex: …` → `-lP`, not `-lF`): in over a third
   of the files → `FIX triggers`, too common: every diff raises it. 0 hits =
   fine, the wrong way is absent.

3 and 4 for many recipes → one shell loop, one line per recipe.

## Step 2 — Does `when` say when, does the code still say so

`when` of each recipe in the batch, by the kinds of `write-recipe` Step 2
(COMPONENT = binds a component whatever the change is about; SITUATION = how to
do one technical thing). First hit per line → `FIX when`, line quoted as
evidence:

- both kinds: tells how: a step of the solution, a helper, the architecture
  wanted;
- both kinds: names bad code or a broken rule ("one method mixes …"), not a
  defect seen from outside;
- COMPONENT: a line that is one defect ("the list shows old rows"); no line for
  creating it, or none for extending it, though the rule holds then. "Its
  business rules change or a bug in it is fixed" = an event, right as it is.
- COMPONENT, a line PRESENT but narrower than the rule: "fixing access problems
  in a handler", though the rule binds every fix. Test per such line: a task of
  that event that never touches the rule's subject — must the code still follow
  `what`? Yes → agents drop the rule in that task; name the plain event.

COMPONENT without a line for fixing, removing or restructuring = no fault: its
author left the event out on purpose (a name stays through a fix).

Each `when_on_review` line, by the table of `write-recipe` Step 2 → first miss
`FIX when_on_review`, line quoted: needs a run or history to decide; names the
mistake instead of the change; names no concrete thing; as wide as `paths`.

SITUATION with outside defects among its lines = right, never `FIX when` for it.
`find_recipe` returning the recipe proves nothing about its lines: read them.

Per batch:

1. Bodies: ONE `find_symbol(symbols: [<recipe paths>])`. File answered as an
   outline → read that file with the default code read tool.
2. Names of helpers, types, files in `what`, `check`, body →
   `find_symbol(symbols: [<≤ 20 ids>])`, bodies on, not `metaOnly`: the example
   must match today's signature. ≤ 3 calls per batch.
3. In `missing[]` → `git grep -lwF '<bare name>' -- ':!<dir>'`; found → exists
   (constant, key, script). Not found → ONE
   `hybrid_search(query: "<name> <what the rule does>", metaOnly: true, limit: 5)`
   for the successor.

| Seen                                                            | Verdict                                         |
| --------------------------------------------------------------- | ----------------------------------------------- |
| helper gone, successor does the same job                        | `FIX what` + `check`, body                      |
| helper gone, no successor                                       | `RETIRE`                                        |
| exists, call in the example no longer fits                      | `FIX body`                                      |
| exists, area moved                                              | `FIX paths`                                     |
| `check` 0, helper used elsewhere                                | `FIX paths` or `FIX check`                      |
| `check` 0, helper used nowhere, recipe older than 30 days       | `RETIRE`                                        |
| `check` 0, recipe newer (`git log -1 --format=%cs -- <recipe>`) | `KEEP`, reason `not used yet`                   |
| recipe names no helper (rule forbids something)                 | example compiles against today's names → `KEEP` |

The `git log` in the table is allowed: it reads a recipe's date, not the history
of code.

## Step 3 — Twins

1. Read all `what` lines of Step 1: same helper or same act, overlapping areas →
   pair.
2. Per recipe of the batch, no `relativePath`, sent together: SITUATION → two of
   its `when` lines (one change to make, one defect) as `find_recipe(intent:)`;
   COMPONENT → its `what` as the intent: the `when` lines are shared by design.
   Review-only →
   `find_recipe(mode: "review", relativePath: <file of its area>)`, compare each
   `what`. Pair from 1 → all lines of both.

| Answer                                  | Read as                                                   |
| --------------------------------------- | --------------------------------------------------------- |
| `confident`, itself alone               | no twin                                                   |
| another recipe, its `what` = same rule  | twin → `MERGE` on the weaker, `KEEP` / `FIX` on the other |
| another recipe, other rule, same `when` | no twin; `what` does not name its aspect → `FIX what`     |
| itself not returned                     | not findable → `FIX when`; not indexed yet → say so       |

3. More than 40 recipes covering one area, over 12 of them COMPONENT → print
   `CROWDED <glob>: <n>`: some never reach the agent. Say which bind only one
   technical situation and could become SITUATION rules.

`noRecipeCollections` / tool absent → item 1 only, print
`TWINS by reading only — find_recipe not available`. Weaker = fewer callers of
its helper, then narrower area.

## Verdict

Final answer = the block below, copied, slots filled: ONE line per recipe, worst
first, path as plain text. No table, no other wording of a verdict; the
`NO REVIEW CONDITION` and `NOT CHECKED` lines are always printed. Several faults
→ `RETIRE` > `MERGE` > `FIX`, FIX fields joined with `, `:

```
AUDIT <dir | scope>: <n> recipes, <k> deep
<recipe path>: KEEP — <helper> at <file>
<recipe path>: FIX <field>[, <field>] — <reason> | evidence: <file, symbol or command result>
<recipe path>: MERGE <other recipe path> — <reason> | evidence: <when line> → <answer>
<recipe path>: RETIRE — <reason> | evidence: <file, symbol or command result>
CROWDED <glob>: <n> COMPONENT recipes       (only when over 40 recipes)
NO REVIEW CONDITION: <n> recipes — <paths; over 10 → <folder> <n>, …>     (none → NO REVIEW CONDITION: none)
NOT CHECKED: <n> recipes — <steps skipped> — <folders>     (none → NOT CHECKED: none)
Which of these should I apply?
```

A recipe that saw Step 1 only never gets `KEEP`: it counts under `NOT CHECKED`.
All `KEEP` → no question. Subagent / nobody to ask → verdicts are the result;
stop.

## Apply — after the user picks

- `FIX`, `MERGE` → `Skill(tea-rags-recipes:write-recipe)`, one recipe per pass,
  with the verdict line. MERGE: revise the kept recipe first. User asks to close
  `NO REVIEW CONDITION` → same skill, `when_on_review` the only edit.
- `RETIRE`, and the merged-away file of a `MERGE` → user agreed to THIS file →
  `git rm <recipe path>`; no agreement → leave it. Then
  `index_codebase(project=<alias>)`, no `--force`. Subagent or linked worktree →
  no index; print `retired, not indexed — index after merge`.

## Do NOT

- Edit a recipe, or delete one, on your own verdict.
- Call a recipe stale because a name is absent from `find_symbol` alone (Step 2
  item 3 first).
- Change the code to make a recipe true.
