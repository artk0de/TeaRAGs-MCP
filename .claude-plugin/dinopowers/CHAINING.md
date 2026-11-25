# dinopowers Chaining Rule

## Chaining rule (MANDATORY)

Wrapped `superpowers:` skill may instruct next `superpowers:Y` (TDD after
planning, verification after editing, review after completion…). **Redirect
every onward `Skill(superpowers:Y)` → `Skill(dinopowers:Y)` when wrapper
exists.**

Wrapped — use `dinopowers:` form, NOT `superpowers:`:

- `dinopowers:brainstorming`
- `dinopowers:executing-plans`
- `dinopowers:finishing-a-development-branch`
- `dinopowers:receiving-code-review`
- `dinopowers:requesting-code-review`
- `dinopowers:systematic-debugging`
- `dinopowers:test-driven-development`
- `dinopowers:verification-before-completion`
- `dinopowers:writing-plans`
- `dinopowers:writing-skills`

Why: wrapper injects tea-rags signals (ownership, churn, imports, bugFixRate,
risk tiers) BEFORE inner skill; direct `superpowers:Y` skips it.

**Evidence handoff, not workflow restart.** Carry the target paths/ids, current
bodies, labels, edges, chosen templates, test locators and loaded instructions
into the next skill. A gate consumes that evidence before requesting tools.
"First call" / "MUST search" applies only to an unresolved fact, never forces
rediscovery or rereading. Known target → `find_symbol` for missing body/labels;
known relationship → graph tool for missing edges. `semantic_search` discovers
unknown behavior, not named files or already chosen references. Explicit broad
area research still runs its missing preset scans. A new turn or compaction does
not invalidate retained evidence; missing text or a relevant edit does. Never
infer an unseen body from an outline or invent absent labels.

`superpowers:Y` direct only when Y not listed (e.g.
`superpowers:using-git-worktrees`, `superpowers:subagent-driven-development`).

## Missing superpowers (MANDATORY)

Every wrapper chains into a superpowers skill; dinopowers does not bundle
superpowers. Availability check — in this order, plan-only included:

1. `$Y` / `superpowers:Y` in your skills list → available.
2. Not in the list → that is NOT evidence: the skills list is truncated to a
   character budget, and superpowers often falls off it. Read its installed file
   with ONE command — Codex:
   `ls $CODEX_HOME/plugins/cache/*/superpowers/*/skills/<Y>/SKILL.md` (default
   `~/.codex`) — run that glob as written: the plugin sits one level down, under
   a marketplace dir (`cache/<marketplace>/superpowers/<version>/`), so a bare
   `ls cache` never shows it. Read that file only at the wrapper's chain step,
   after its enrichment — a plan's first step loads the wrapper alone, never
   "load `$dino-Y`, then `$Y`". superpowers is a separate plugin, never under
   the dinopowers or tea-rags dir — a hand-built path there failing proves
   nothing; run the glob. Found → available; invoke `Skill(superpowers:Y)` after
   the wrapper's required enrichment.
3. Only when step 2's glob itself matches nothing (or the invocation fails) →
   unavailable: STOP and ask the user to install superpowers:

- Source: https://github.com/obra/superpowers
- Claude Code: `/plugin install superpowers@claude-plugins-official`
- Codex / Cursor: the install steps in the superpowers repository README

Unavailable: NEVER run the wrapper's tea-rags enrichment alone and present it as
the full workflow. A wrapper whose SKILL.md requires its enrichment regardless
(verification-before-completion's scan) runs it first; the missing skill then
blocks only the inner step and any completion claim.
