---
name: mr-review
description: >-
  Signal-driven review of merge request or local branch — rank diff risks via
  tea-rags (blast radius, fragile zones, silo style, missing tests, doc
  invariants, cycles, naming), emit plain-language comments each naming a
  concrete fix. Triggers on "review this MR <url>", "review MR/PR", "проведи
  ревью MR", "сделай ревью ветки", "review my branch". NOT for building reviewer
  context before requesting review (use dinopowers:requesting-code-review), NOT
  for health scan without a diff (use risk-assessment), NOT for debugging a
  concrete failure (use bug-hunt).
codex-description: >-
  Signal-driven review of a merge request or local branch — rank diff risks
  (blast radius, fragile zones, missing tests), comments naming concrete fixes.
  Triggers "review this MR <url>", "review MR/PR", "review my branch", "проведи
  ревью MR", "сделай ревью ветки". NOT naming fit of my changes (review_changes
  naming), NOT reviewer context (requesting-code-review), NOT health scan w/o
  diff (risk-assessment), NOT debugging (bug-hunt).
argument-hint: "[MR/PR URL — omit for local review]"
---

# MR Review

9-dimension diff scan → actionable comments. Signals decide WHAT to flag;
comment states fact in plain words + names fix. Local = chat report. External =
inline MR comments behind ONE draft-gate, signed, each titled `[major]` or
`[minor]`.

## Rules

1. **Execute YOURSELF** — no subagents.
2. **Git signals ONLY from overlay** — never `git log` / `git blame`. Diff
   acquisition (Phase 1) = sanctioned exception: review INPUT, not signals.
3. **No built-in Search/Grep** — tea-rags tools per
   `tea-rags://guide/tool-choice`.
4. **Evidence filter is hard.** Every finding rests on signal value or concrete
   code (symbol, line, sibling pattern). Can't cite → drop in Phase 4, never
   soften into speculative "maybe consider…" nit. Evidence = INTERNAL gate;
   reader wording = rule 6.
5. **Every posted comment carries a fix.** Now + Why it matters + Suggestion. No
   actionable suggestion ("this file is fragile") → demote to observation, never
   post.
6. **Speak human, not signal.** Body states FACT the signal stands for ("30+
   modules import this"), never signal itself. Banned above the signature line:
   the product name, tool names ("get_callers shows…"), payload keys (`git.*`,
   `codegraph.*`), preset/label jargon (`concerning`, `deep-silo`), UUIDs,
   scores, dimension codes. Translation table:
   `references/delivery-contract.md`.
7. **Cite only reader-openable paths** — files tracked in MR's repo. Agent
   session context (CLAUDE.md, `.claude/rules/**` incl. gitignored `.local/**`,
   memory, SessionStart digest, skills) is NEVER evidence in a comment.
8. **Depth → `find_symbol`, never Read** — `symbol=<symbolId>` for body,
   `relativePath` for outline; several named ids / files → ONE `symbols=[<ids>]`
   (core Invariants), never one call each.
9. **External posting ALWAYS behind one whole-batch draft-gate confirm** —
   circuit breaker, not decoration. Posted without it → restart Phase 5.
10. **Every dimension gets its call.** "Not assessed" has three reasons only:
    the tool is absent from the tool list; its call failed (quote the error);
    the diff gives it no input (no changed function, own file). "Not run", "not
    completed", "partial review" = a call you still owe: make it, then report.

## Flow (MANDATORY — no phase, no scan call skipped)

```text
0. RESOLVE   → mode (URL? external : local) + checkout path + freshness
1. ACQUIRE   → unified diff + MR title/description/author
2. MAP       → ONE find_symbol(project=<alias>, path=<checkout>, symbols=[<touched files>],
                rerank="hotspots")
              → hunks × outline → {file, changedSymbols[], chunkUUIDs[], overlay}
              MAP always precedes the first review_changes / naming call of this
              review — never jump from ACQUIRE to a verdict call.
3. SCAN      → 9 dimensions, calls as in references/dimension-playbook.md.
              Right after MAP, one parallel batch, before any verdict:
                get_callers(symbolId) per changed symbol
                find_symbol(symbols=[<changed ids>], rerank="blastRadius")
                find_similar(positiveIds=[<changed ids>])
                semantic_search(<concept>, documentation="only") per concept
                find_cycles(pathPattern=<touched dirs>)
                find_symbol(symbols=[<mirrored test paths>])
                review_changes(...) + review_changes(sections=["naming"])
              → SCANNED line; a 0 in it = make that call now
              last scan step, before 4: recipe list → KEPT line →
              ONE find_symbol(symbols=[<kept recipes>]) → verdict per recipe
4. CLASSIFY  → severity + evidence filter + dedup
5. DELIVER   → local: chat report | external: draft-gate → post
              (references/delivery-contract.md)
```

## Phase 0: RESOLVE

**Mode:** `$ARGUMENTS` contains URL → external. Else local.

**Checkout:** local mode → cwd; external mode → local checkout of MR's repo
(checkout REQUIRED). Every call passes `path=<checkout>`. Answer reports no
index for that repository → STOP, print register + index instruction. Never scan
unindexed repo.

**Freshness (gate — skipped → stale index misses recent base changes, signals
lie):** external → `git fetch` target branch; index behind target → incremental
`index_codebase project=<alias>`. Local → `tea-rags://guide/freshness` (lag ≠
unusable, reindex triggers; linked worktree: no reindex — overlay reads tree).

## Phase 1: ACQUIRE

**External:** unified diff + MR title/description/author + head commit
(permalinks) via session's MR-platform mechanism (platform CLI / platform MCP
server / http-client — whichever configured; skill names no commands). No
mechanism → STOP external mode ("no MR-platform mechanism available"), offer
local mode on checked-out branch instead.

**Local:** `git diff <merge-base main..HEAD>` + uncommitted (`git diff HEAD`).
On main → uncommitted only. Empty diff → STOP, say so.

MR description = review intent — feeds D6 invariants.

## Phase 2: MAP

1. Parse hunks → touched files + changed line ranges (new side).
2. Touched source files — cap 15, above → ask user to narrow scope — in ONE
   `find_symbol project=<alias> path=<checkout> symbols=[<file 1>, <file 2>, …] rerank="hotspots"`
   → outline per file (rows keyed by `request`, misses in `missing`). Intersect
   changed ranges with symbol spans → changed symbols + chunk UUIDs.
3. Output per file: `{file, changedSymbols[], chunkUUIDs[], overlay}` — working
   set every Phase 3 dimension reads. Overlay = labels from
   `rankingOverlay.{file,chunk}.*` + raw values from payload `git.*`,
   `codegraph.symbols.*` (payload never carries labels).

Non-indexed touched files (new in MR, generated, docs) → `overlay: none`, still
eligible for D6; never fabricate overlay for them. Local mode: row with
`treeState` = pre-edit index copy, lines stale → `find_symbol` for current code.

## Phase 3: SCAN

Nine dimensions over working set, parallel blocks. Full per-dimension
parameters + severity mapping:
[references/dimension-playbook.md](./references/dimension-playbook.md) — execute
its parameter blocks byte-exact (diff-review has no block: its call is the table
row).

| Dimension     | Catches                                                                                               | Mechanism                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| blast-radius  | hidden coupling, hub edits                                                                            | `get_callers` per symbol + ONE `find_symbol(symbols=[<changed ids>], rerank="blastRadius", metaOnly=true)` → overlay fanIn/transitiveImpact/isHub                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| shotgun-twins | co-change siblings untouched in MR                                                                    | `find_similar` batch on changed chunks + taskIds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| fragile-zone  | edits in panic zones                                                                                  | overlay bugFixRate/churnVolatility/burst — 0 calls                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| silo-style    | non-owner edits silo file                                                                             | blameDominantAuthor\* + proven neighbors as reference                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| tests         | scenarios at risk, uncovered changes                                                                  | tests-as-context + stratified per-cluster coverage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| invariants    | diff contradicts docs/specs                                                                           | `semantic_search documentation="only"` on concepts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| cycles        | MR introduces import/call cycle                                                                       | `find_cycles` scoped to touched dirs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| naming        | new names off the project vocabulary                                                                  | local: ONE own `review_changes(changes:{base:<target branch>}, sections:["naming"], project, path)` call (not folded into diff-review's) — named in the plan even when verdicts are already in context (they come from that call), no hand-built `names[]`; external (MR not checked out — tree lacks its code): `get_naming_lexicon names[]` from the diff's added-line declarations (`kind` param/local/field/constant/return/type; called method → `return`), never `changes` / `review_changes` on the local tree. Report = the Phase 5 **Local** D8 shape, copied (one form, defined there)                                                                                                                                                                                                                                                                                                                                                                                       |
| diff-review   | incomplete changes, cohesion, diff-scoped architecture, dependency norms, stale docs, project recipes | local: `review_changes(changes:{base}, project, path)`, no `sections` (omitted = every registered section); external (MR not checked out — tree lacks its code): no `review_changes`, plan line `diff-review: judged from the MR diff hunks — review_changes not run (MR code not in local tree)`. Naming is D8's own call → this answer's `naming` section not reported again; architecture findings (+ `change.nonLocal`, `change.resolved`; never `change.persisting`) → `tea-rags:architecture-diagnostics` Phase 3h decides each (classification + its `repair/<family>.md`), not this skill's evidence/fix gate — never re-judge or hedge them; severity follows `tier` (critical > active > structural), `change.touchedActive` = high; norms: list every `MISFIT` (edge + `expectedPath`), note `exclusionsUnchecked`; docReferences: each `referencing` / `brokenIntroduced` row = doc section to update in this MR; recipeTriggers, recipeReview → **Project recipes** below |

**Batch, then count.** The Flow's scan batch goes out before any finding is
written; `review_changes` answers none of the other dimensions. After it print,
before the recipe step:
`SCANNED callers <n> · similar <n> · documents <n> · cycles <n> · tests <n> · naming <n> · diff <n>`
— n = calls made. A 0 without a rule 10 reason → make the call, print the line
again.

**Project recipes** (part of diff-review; project without a recipes collection →
skip):

1. List, after the diff-review and naming answers. Local → ONE own call
   `review_changes(changes:{base}, sections:["recipeReview","recipeTriggers"], project, path)`;
   those sections of the diff-review answer = cut on a large MR, unused.
   External → ONE
   `find_recipe(mode: "review", relativePath: [<changed files>], project, path)`.
   Rows < `total`, or `truncated.omitted` > 0 → same call per half of the
   changed files (`files:` / `relativePath:`) until nothing is cut. This answer
   lists rules, it judges nothing; the review goes on with step 2.
2. Keep every recipe with ≥ 1 `whenOnReview` line true of the diff + every
   `recipeTriggers` row; one recipe in both → once. Print NOW, before any other
   call: `KEPT <n> of <listed>: <recipe paths | none — no line is true>`
3. Kept → the very next call = ONE `find_symbol(symbols: [<recipe paths>])`,
   judge the diff by `what` + body. Every kept recipe → its line in the
   `### Project rules` block of the report (Phase 5). Kept, not opened → report
   not ready: open, judge, then write. "Project rules not assessed / unverified
   / incomplete" is never a limitation to print.
4. Violated → finding whose `Suggestion` = the recipe's `what`, applied to this
   code; effect should block the merge (wrong result, lost data, broken caller)
   → major, else minor. Not violated → no finding.
5. `withoutReviewCondition` > 0 → its line in that block, never "all rules
   followed".

Gating: codegraph on (graph tools `get_callers` / `find_cycles` in tool list;
unsure → `tea-rags://project/<alias>/metrics?section=registry`) → D1 + D7 + D8
run on graph. Off → D7, D8 "not assessed" (no substitute; never "no cycles"); D1
degrades to name-matched callers (`hybrid_search` symbol name + ONE
`find_symbol` over the hits), every comment on it says callers found by name,
not call graph — lower bound, never "these are all the callers". tests follows
tests-as-context preflight.

Call budget: ≤20 tea-rags calls typical MR, ≤27 at every cap (playbook).
Exceeded → narrow scope with user, never silently truncate coverage.

## Phase 4: CLASSIFY

1. Dedup findings by file:line — keep highest severity. Two findings on same
   symbol → merge into one.
2. Cross-dimension overlap on same file/symbol → escalate one level (fragile +
   blast-radius → major).
3. Evidence filter pass: no citable signal label / code reference → DROP
   finding. Observations (non-posted class) survive only into chat summary,
   never into posting contract.
4. **Fix gate:** write the suggestion — concrete file/symbol/pattern to follow.
   Can't name one → demote to observation. Architecture findings skip steps 3–4:
   the Phase 3h disposition stands.
5. **Source-visibility gate:** every cited path must be tracked in the MR's repo
   (`git ls-files --error-unmatch`, not `git check-ignore`d). Agent-side path →
   restate the point from the code, else drop the finding.
6. **Volume cap:** ≤8 posted comments, ≤5 major. Overflow → one summary line
   each, never extra inline comments.
7. **Write the comment** in the template of `references/delivery-contract.md`,
   opened now: title, `Now` with link + ≤ ~6 verbatim lines, `Why it matters`,
   `Suggestion`, one sentence each, ≤1 number, zero signal jargon (rule 6).
8. Output finding list in delivery-contract shape (Phase 5).

## Phase 5: DELIVER

Contract shape + conventions + degradation:
[references/delivery-contract.md](./references/delivery-contract.md).

**Local:** chat report — findings by severity (major first), observations.
Findings use the comment body, link = plain `path:line`. No posting. **Checks,
Project rules + D8 naming override the severity grouping, local too:** emit
exactly this block, all three headings, copied, one finding per line — plan-only
answers too, NOW, slots filled from verdicts already in context (else
`[planned; not run]`); "the block must follow the format" = block not emitted:

```
### Checks
callers: <changed symbols looked up> → <who depends on them; what breaks | nothing breaks>
similar code: <what was compared> → <sibling needing the same edit, file | none>
documents: <concepts looked up> → <contradicted statement, file:line | none>
cycles: <directories> → <new cycle | none>
tests: <changed symbols> → <test file per symbol | none>
history and ownership: <fact | nothing unusual>

### Project rules
RECIPE <recipe path> → violated: <file:line> | followed: <evidence, file:line> | not applicable: <reason>
listed: <n>; opened: <n>; without a review condition, not checked: <n>

### Naming
MISFIT
- <relPath>:<line> — [minor] <plain observation; consequence; fix = suggestion, as in <holder>>
COLLISION
- <relPath>:<line> — [minor] <plain observation; names the existing declaration's file>
NEW_TERM
- <relPath>:<line> — <plain observation; a rename only when alternatives exist>
conforming: <n>; novel: <n>
```

The verdict word appears only as the group heading, never in a finding line (no
tool names either). `<relPath>:<line>` comes from `review.findings[]`; a count
or line number the review answer lacks → `n/a`. The summary never names the
review mode.

**`### Checks`, same block:** all six lines, each from its own answer; a line
without one → rule 10 reason after the arrow. The only place for review limits
besides "tests not run".

**`### Project rules`, same block:** one `RECIPE` line per kept recipe, also
when no rule is broken; the `listed:` line always. Project without a recipes
collection → `listed: no recipes collection`, nothing else under the heading. No
`followed` for a recipe not opened.

**External:** draft table (`file:line | severity | title | suggestion`) → ONE
whole-batch confirmation → agent posts inline comments + summary via session's
MR-platform mechanism (MCP server preferred, else CLI, else http-client) →
per-comment posted/failed status, failed retried once then surfaced in chat.

Never post without the gate. Never claim posted without per-comment status. No
mechanism → print contract in chat, mark "delivered locally".

## Anti-patterns (not covered by Rules)

- **20 comments on one MR** → cap 8, fold rest into summary. Wall of nits gets
  dismissed whole.
- **One batched hybrid_search for all clusters' test coverage** → BM25 crowding
  fabricates "untested". Stratify per domain cluster (playbook D5).
- **External mode: reviewing MR-branch state instead of diff-vs-indexed-base** →
  review diff like human reviewer; no MR-branch checkout, no per-MR reindex.
  (Local mode reads your tree via `path` — that is the diff.)
- **Hardcoding platform commands (glab/gh) into flow or comments** → delivery =
  agent's session mechanism; skill emits contract only.
