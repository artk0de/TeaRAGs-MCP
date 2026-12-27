---
name: harvest-recipes
description: >-
  Use when a project has few or no recipes and rules worth recording must be
  found first: scan written instructions, repeatedly fixed code and hand-made
  copies of shared helpers, answer with a table of candidates with evidence, ask
  which to write. Triggers on "find rules worth recording", "harvest recipes",
  "what should become a recipe", "which conventions do agents miss here",
  "bootstrap recipes for this project", "собери рецепты", "найди правила для
  рецептов", "какие правила проекта стоит записать", "что оформить рецептами".
  NOT writing / changing a recipe for a rule already named (→
  tea-rags-recipes:write-recipe), NOT checking recipes that exist (→
  tea-rags-recipes:audit-recipes), NOT looking a rule up (→ find_recipe), NOT a
  code-health scan (→ tea-rags:risk-assessment).
codex-description: >-
  Use when rules worth recording as recipes must be FOUND in a project: scans
  instructions, repeated fixes, hand-made copies of helpers; answers a candidate
  table, writes nothing. Triggers "harvest recipes", "find rules worth
  recording", "собери рецепты", "какие правила стоит записать". NOT a rule
  already named ($write-recipe), NOT checking present recipes ($audit-recipes),
  NOT code health ($risk-assessment).
argument-hint: "[area path or glob] [review remarks]"
---

# Harvest recipes

Output = table of ≤ 10 candidates with evidence + one question. **Writes no
file.** No evidence → no candidate, however sensible the rule sounds; 0 rows is
a valid result.

Every tea-rags call: `project=<alias>` + `path=<your working directory>`. Scope
= area the user named, else whole project (say so). Budget: ≤ 40 tool calls in
all; per-source caps below. Cap hit → next source, name it under `NOT SCANNED`.

## Step 1 — Collect, five sources

**A. Written instructions** (≤ 6 calls)

1. `git ls-files -- ':(glob)**/CLAUDE.md' ':(glob)**/AGENTS.md' ':(glob)**/CONTRIBUTING*' ':(glob).claude/rules/**' ':(glob).cursor/rules/**' '.github/copilot-instructions.md'`
2. Read those that govern the scope, nearest first. Keep lines that bind CODE
   (use X, never Y, always do Z before W); skip workflow, commit, formatting,
   anything a linter already enforces.

**B. Fixed again and again** (≤ 8 calls)

1. ONE
   `semantic_search(query: "<main job of the scope> ||| <second job> ||| <third job>", rerank: "bugHunt", metaOnly: true, limit: 15)`.
2. ≤ 5 files with the highest `bugFixRate` →
   `git log -n 10 --format='%h %s' -i --grep=fix -- <file>`. Run it: the general
   "never `git log`" rule is about finding WHEN code changed; here the commit
   SUBJECT is the evidence, and no tea-rags tool returns it.
3. Same reason ≥ 2 times → candidate; right way = what the latest fix does
   (`find_symbol` on the member it changed).

**C. Helper beside hand-made copies** (≤ 12 calls)

1. ONE `rank_chunks(rerank: "blastRadius", chunkType: "function", limit: 15)`
   (scope → `pathPattern`), plus helpers named in A. Keep ≤ 5 that wrap a
   mechanism callers could write by hand; skip getters, type guards, entry
   points.
2. Each → `find_similar(positiveIds: [<helper id>], limit: 5)`. Hit doing the
   same job without the helper = a copy.
3. Copy found → `get_callers(symbolId: <helper id>, limit: 10)`: ≥ 3 callers =
   helper is canonical. Fewer → no candidate, unless A names the helper.
   Codegraph off / empty → `git grep -lwF <helper name>`, ≥ 3 other files.

**D. Review remarks** — only text the user gave (paste, file, PR link). None →
skip. Never fetch reviews unasked.

**E. Lookups without a sure rule** (≤ 8 calls)

1. `tea-rags recipes misses --project <alias> --limit 100 --json` — intents
   `find_recipe` answered `none` or `possible`, newest first. Command absent or
   `total: 0` → `NOT SCANNED lookups — <reason>`, go on.
2. Group entries of one situation, whatever the wording. Keep groups of ≥ 2, ≤ 5
   largest. Entry without `relativePath` = maybe a check of an earlier harvest
   or write-recipe → counts only beside one that has it.
3. Group holds a `possible` entry → repeat its
   `find_recipe(intent, relativePath)`; a returned `what` governs the situation
   → drop the group.
4. Group left → ONE
   `semantic_search(query: <situation>, metaOnly: true, limit: 5)`. Code shows
   one right way → candidate, Step 2 like any other. None or several ways →
   drop.

An entry = a question somebody asked, never evidence. Do not cite it as one.

## Step 2 — Filter

Candidate survives only when ALL hold; first miss drops it:

| #   | Test               | Pass =                                                                                                              |
| --- | ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| 1   | right way exists   | helper or proven example in the code today, file + symbol seen in this session                                      |
| 2   | wrong way was real | place cited: fix commit, copy, review remark — or a written instruction forbids it                                  |
| 3   | neighbours hide it | `git grep -lwF <helper name> -- '<area>'` → under half of the area's files; at half or more an agent sees it anyway |
| 4   | no recipe says it  | `find_recipe(intent: <situation>, limit: 3)`, no `relativePath` → no returned `what` states the same rule           |

- Test 4 once per survivor of 1–3, ≤ 10 calls. `reason: noRecipeCollections` →
  stop calling, passes for all. Tool absent → read `what` of files under
  `recipes/`; no such directory → passes.
- Review-only recipes answer no intent → ONE
  `find_recipe(mode: "review", relativePath: [<scope dirs>])` for all survivors,
  read each `what`.
- Recipe exists, says it differently or outdated → not a candidate; line
  `EXISTS <recipe path> — <difference> → tea-rags-recipes:audit-recipes`.
- Two candidates, one RULE → one row. Two rules needed in one situation
  (structure and naming of a new service) → two rows.
- Over 10 left → keep rules whose breach needed a fix commit first, then more
  places of evidence.

## Step 3 — Answer, then ask

```
CANDIDATES <n> (scope: <area | whole project>)

| # | Rule | Obligatory when | Check on review when | Area | Evidence |
| - | ---- | --------------- | -------------------- | ---- | -------- |
| 1 | <right way, naming the helper; the main thing not to do> | <circumstances known before coding \| review only> | <the diff adds / changes / removes …> | <glob>[, <glob>] | right: <file> <symbol>; wrong: <file> <symbol> [<commit>] \| forbidden by <instruction file> |

DROPPED <rule> — <test that failed>        (≤ 5 lines, near misses only)
NOT SCANNED <source or area> — <reason>    (nothing left out → NOT SCANNED none)
Which should I write? Numbers, "all" or "none".
```

- `Obligatory when` = events of the task, never signs of bad code. Rule binds a
  kind of component whatever the change is about → name the component's events:
  a new one, more behaviour, a fix, a step removed, restructured, renamed.
- `Check on review when` = the circumstance as a diff shows it, true of right
  and wrong code alike; no trace in a diff → `—`. Only the finished change can
  be judged → `Obligatory when` = `review only`.
- `Area` = globs of the files the rule governs, each naming ≥ 1 file.
- 0 candidates → `CANDIDATES 0 (scope: <…>)`, `DROPPED` + `NOT SCANNED` lines,
  no question.
- Subagent / nobody to ask → table is the result; stop.

Wait for the answer. Chosen → `Skill(tea-rags-recipes:write-recipe)` with rule,
both conditions, area, evidence of ONE row; next row only after that pass has
reported.

## Do NOT

- Create or edit anything under `recipes/`, draft a recipe text in the answer.
- Offer general good practice, or a rule whose wrong side you only imagine.
- Treat an instruction line as proof of the right way: test 1 needs the code.
