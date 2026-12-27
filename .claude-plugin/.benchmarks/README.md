# Skill Benchmarks

Eval-driven optimization results for tea-rags plugin skills and rules.

## Structure

```
benchmarks/
├── <skill-name>/
│   ├── benchmark.md    — results, iterations, delta, changes (committed)
│   └── workspace/      — evals, snapshots, iteration dirs (gitignored)
│       ├── evals.json
│       ├── skill-snapshot/
│       └── iteration-N/
```

- **benchmark.md** — committed. Permanent record of optimization results.
- **workspace/** — gitignored. Created by `/optimize-skill` on demand. Contains
  eval cases, skill snapshots, iteration outputs. Recreatable.

## Usage

- **Optimize a skill:** `/optimize-skill <skill-name>` — runs eval-driven
  methodology, persists benchmark.md
- **Re-verify:** read `workspace/evals.json` (or regenerate), run with-skill
  eval, compare against benchmark.md

## Current benchmarks

| Skill                                                                | Date       | Evals | With-skill                                                                                                                                | Baseline                                  | Delta                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------- | ---------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| doc-references routing (kv08a, ltqx3, gj9mb, 255yf, fljqi)           | 2026-12-20 | 8     | Claude: 8/8 latest run per case (kept: D1 r1 FAIL, D8 r1 FAIL, D8 r2 void); Codex x3: 24/24 PASS                                          | n/a                                       | Claude opus x1 + Codex x3 (gpt-6.1-sol medium, isolated-10, plugin 0.57.1 @ 644a2e5a2), fixture MCP; D1-D8 3/3 each on Codex, Codex core hook 9,576 chars verbatim in all 24 rollouts (cap 9,580) - see README in the suite                            |
| tea-rags:collections (ghdvs.4, xjw2c, 1gc6b, bp46g.5, gj9mb)         | 2026-12-20 | 16    | gj9mb: Claude 4/4 (15 update globs, 16 --doc-drift-ignore, controls 1 carve-out, 2 remove); Codex x3 11/12 (1 3/3, 2 2/3, 15 3/3, 16 3/3) | n/a                                       | Claude Sonnet subagent actors x1 + Codex gpt-6.1-sol medium x3 (isolated, plugin 0.57.1 installed from harness/codex), plan-only; case 2 r1 omitted --keep-data (answer variance, skill states it); Codex x3 for cases 3-14 still owed - see benchmark |
| zcode-harness (plugin → ZCode adaptation)                            | 2026-11-09 | 22+6C | 100% (22/22; scripts 5/5)                                                                                                                 | 74% (17/22 combined controls fail-points) | adaptation, not skill opt — cases imported from search-cascade/working-tree/index-lag + ZCode deltas (Bash rg channel, resource CLI, no SubagentStart); subagent-context forwarding UNVERIFIED live — see benchmark                                    |
| zcode-harness (update-path suite)                                    | 2026-11-09 | 9     | 100% (3 live + 5 unit + control)                                                                                                          | n/a                                       | `tea-rags update` syncs ZCode plugins via the real CLI; guard-based release pin (never past the client, never a downgrade); live 0.55.8→0.56.0 verified then restored — see benchmark                                                                  |
| zcode-harness (full corpus, user-requested)                          | 2026-11-09 | 474   | 100% after fix iteration (464 first run)                                                                                                  | n/a                                       | every shipped artifact's cases; caught + fixed a real mention-naming defect (tea-rags:dino-X → bare dino-X); the 10 first-run FAILs closed by wording pins in the shared skills + one case-framing fix, controls held — see benchmark                  |
| zcode-harness (tea-rags-setup from zcode)                            | 2026-11-09 | 15    | 100% (15/15, plan-only)                                                                                                                   | n/a                                       | install 0.8.4: zcode Step 5.7 row + detect.mjs zcode detection (live-verified); zcode arm of the tea-rags-setup-install suite (×3 Codex arms still pending) — see benchmark                                                                            |
| harness-context-economy (Task 12 gate)                               | 2026-10-23 | ~620  | 0 unintended regressions (A/B vs main)                                                                                                    | n/a                                       | always-on context ~82 KB → 6.5 KB; core fix 81a49819e; stale expectations → bead 9lynw.24 — see benchmark                                                                                                                                              |
| search-cascade                                                       | 2026-03-29 | 20    | 100%                                                                                                                                      | 22%                                       | +78pp                                                                                                                                                                                                                                                  |
| search-cascade (ripgrep overreach)                                   | 2026-05-07 | 9     | 100%‡‡                                                                                                                                    | 44%                                       | +56pp‡‡                                                                                                                                                                                                                                                |
| search-cascade (deferred-loading fixes)                              | 2026-06-19 | 10    | 100%                                                                                                                                      | 70%                                       | +30pp (after=before; no regression — see benchmark Limitation)                                                                                                                                                                                         |
| search-cascade (outline / TOC drill-down)                            | 2026-09-15 | 14    | 100%                                                                                                                                      | 86%                                       | +14pp (before-fix 86%: stale "all method bodies" claim; product defects fixed in code — see benchmark 2026-09-15)                                                                                                                                      |
| working-tree-injection (subagent cwd addressing)                     | 2026-10-02 | 10    | 100%                                                                                                                                      | 50%                                       | +50pp vs old block (no-block control 100%: old hard-coded path was net harm) — see benchmark                                                                                                                                                           |
| index-lag-overlay (lag ≠ unusable, shell channel)                    | 2026-10-21 | 15    | 100%                                                                                                                                      | 40%                                       | +60pp; in-situ wrapper-only arm 47% → 100% (incident reproduced verbatim before fix) — see benchmark                                                                                                                                                   |
| addressing-consistency (project = index, path = tree)                | 2026-10-21 | 12    | 100%                                                                                                                                      | 42%                                       | +58pp; schema/prime/cascade contradiction removed, alias reaches subagents via hook + workingTree.project — see benchmark                                                                                                                              |
| codegraph-presence-fallback (cross-cutting)                          | 2026-06-23 | 13    | 100%                                                                                                                                      | 92%                                       | +8pp (correctness pass; registration-gating makes false-claims self-evident — see benchmark Key finding)                                                                                                                                               |
| risk-assessment (codegraph integration TR3)                          | 2026-06-23 | 8     | 100%                                                                                                                                      | ~62%                                      | structural axis prescribed (architecturalHub amplifier + find_cycles) + signal-interpretation codegraph signals; modest Opus delta, value=prescription — see benchmark                                                                                 |
| data-driven-generation (codegraph impact TR4)                        | 2026-06-23 | 4     | 100%                                                                                                                                      | n/a‡                                      | Step 6 IMPACT → blastRadius preset (codegraph on) + custom-weights fallback (off); ‡baseline not re-measured, localized swap — see benchmark note                                                                                                      |
| dinopowers codegraph series (DP1/2/3/5/6/8)                          | 2026-06-23 | 10    | 100%                                                                                                                                      | n/a‡                                      | blastRadius idiom (DP1/2/5) + architecturalHub Call D (DP3) + get_callers reviewer-hub (DP6) + find_cycles inherit (DP8), all codegraph-gated; ‡baseline per session-wide finding — see benchmark                                                      |
| bug-hunt codegraph fault-chain (TR2 done)                            | 2026-06-23 | 4     | 100%                                                                                                                                      | n/a‡                                      | get_callers/get_callees + entryPoint + find_cycles fault-chain navigation, codegraph-gated; completes TR2 (trace_path+blastRadius already shipped)                                                                                                     |
| analytics-rerank + filter-building (TR7/TR8)                         | 2026-06-23 | doc   | n/a                                                                                                                                       | n/a                                       | doc-only catalogues: codegraph composites in cheat-sheet/recipe + codegraph filter examples; no behavioral eval (reference, not routing) — see benchmark                                                                                               |
| explore                                                              | 2026-03-30 | 8+8   | 100%                                                                                                                                      | 12.5%                                     | +87.5pp                                                                                                                                                                                                                                                |
| research-merge                                                       | 2026-03-30 | 15    | 100%                                                                                                                                      | 70%                                       | +30pp                                                                                                                                                                                                                                                  |
| risk-assessment                                                      | 2026-03-30 | 12    | 100%                                                                                                                                      | 10%                                       | +90pp                                                                                                                                                                                                                                                  |
| risk-assessment (pair diagnostics)                                   | 2026-04-23 | 10    | 100%                                                                                                                                      | 60%§                                      | +40pp                                                                                                                                                                                                                                                  |
| coverage-expander                                                    | 2026-04-01 | 10    | 100%                                                                                                                                      | 100%                                      | 0pp\*                                                                                                                                                                                                                                                  |
| expand-coverage (agent→skill, caveman)                               | 2026-07-04 | 14    | 100%                                                                                                                                      | 21%◈                                      | +79pp (caveman held 100%, no regression — see benchmark)                                                                                                                                                                                               |
| install                                                              | 2026-04-12 | 10    | 100%                                                                                                                                      | 100%                                      | 0pp\*\*                                                                                                                                                                                                                                                |
| dinopowers:writing-skills                                            | 2026-04-20 | 12    | 100%                                                                                                                                      | 25%                                       | +75pp                                                                                                                                                                                                                                                  |
| dinopowers:brainstorming                                             | 2026-04-20 | 13    | 100%                                                                                                                                      | 23%                                       | +77pp                                                                                                                                                                                                                                                  |
| dinopowers:writing-plans                                             | 2026-04-20 | 14    | 100%                                                                                                                                      | 29%                                       | +71pp                                                                                                                                                                                                                                                  |
| dinopowers:executing-plans                                           | 2026-04-20 | 15    | 100%                                                                                                                                      | 53%                                       | +47pp                                                                                                                                                                                                                                                  |
| dinopowers:systematic-debugging                                      | 2026-04-20 | 15    | 100%                                                                                                                                      | 27%                                       | +73pp                                                                                                                                                                                                                                                  |
| dinopowers:test-driven-development                                   | 2026-04-20 | 15    | 100%                                                                                                                                      | 20%                                       | +80pp                                                                                                                                                                                                                                                  |
| dinopowers:verification-before-completion                            | 2026-04-20 | 15    | 100%                                                                                                                                      | 13%                                       | +87pp                                                                                                                                                                                                                                                  |
| dinopowers:receiving-code-review                                     | 2026-04-20 | 12    | 100%                                                                                                                                      | 33%                                       | +67pp                                                                                                                                                                                                                                                  |
| dinopowers:requesting-code-review                                    | 2026-04-20 | 12    | 100%                                                                                                                                      | 25%                                       | +75pp                                                                                                                                                                                                                                                  |
| dinopowers:finishing-a-development-branch                            | 2026-04-20 | 13    | 100%                                                                                                                                      | 38%                                       | +62pp                                                                                                                                                                                                                                                  |
| bug-hunt                                                             | 2026-04-20 | 15    | 100%                                                                                                                                      | 53%                                       | +47pp                                                                                                                                                                                                                                                  |
| data-driven-generation                                               | 2026-04-21 | 15    | 100%                                                                                                                                      | 20%                                       | +80pp                                                                                                                                                                                                                                                  |
| data-driven-generation (test-first, triage)                          | 2026-10-14 | 13    | 100%                                                                                                                                      | 69%                                       | +31pp (sonnet subjects) — flag quoting, no-new-test on moves, baseline-before-edit; see benchmark                                                                                                                                                      |
| refactoring-scan                                                     | 2026-04-21 | 14    | 100%                                                                                                                                      | 36%                                       | +64pp                                                                                                                                                                                                                                                  |
| pattern-search                                                       | 2026-04-21 | 14    | 100%                                                                                                                                      | 21%                                       | +79pp                                                                                                                                                                                                                                                  |
| index                                                                | 2026-04-21 | 10    | 100%                                                                                                                                      | 50%                                       | +50pp                                                                                                                                                                                                                                                  |
| force-reindex                                                        | 2026-04-21 | 10    | 100%                                                                                                                                      | 80%                                       | +20pp\*\*\*                                                                                                                                                                                                                                            |
| facade-discipline                                                    | 2026-04-21 | 12    | 100%                                                                                                                                      | 58%†                                      | +42pp†                                                                                                                                                                                                                                                 |
| facade-discipline (iter-2)                                           | 2026-04-21 | +4    | 100%                                                                                                                                      | 75%†                                      | +25pp†                                                                                                                                                                                                                                                 |
| facade-discipline (iter-3)                                           | 2026-04-21 | +3    | 100%                                                                                                                                      | 100%†                                     | +0pp†                                                                                                                                                                                                                                                  |
| dinopowers-chaining-rule                                             | 2026-04-21 | 8     | structural                                                                                                                                | n/a‡                                      | n/a‡                                                                                                                                                                                                                                                   |
| dinopowers-wrappers (description+hook)                               | 2026-04-30 | 15    | 100%                                                                                                                                      | 40%¶                                      | +60pp                                                                                                                                                                                                                                                  |
| dinopowers:executing-plans (v2 data-driven)                          | 2026-05-06 | 10    | 100%                                                                                                                                      | 20%                                       | +80pp                                                                                                                                                                                                                                                  |
| wave1-triggering (4.7 migration, 26 skills)                          | 2026-05-08 | 30    | 30/30 HIGH                                                                                                                                | 16 HIGH                                   | +14 HIGH·                                                                                                                                                                                                                                              |
| wave2-restructure (8 long skills, 4.7)                               | 2026-05-08 | n/a·· | structural                                                                                                                                | n/a                                       | -247 dino lines + 6 ref files                                                                                                                                                                                                                          |
| tests-as-context (feature-creation)                                  | 2026-05-17 | 12    | deferred△                                                                                                                                 | deferred△                                 | Phase 2 baseline ready in `evals.json`, runs scheduled next eval session                                                                                                                                                                               |
| extract-project-patterns (feature-creation)                          | 2026-05-18 | 8     | 100%                                                                                                                                      | 37.5%                                     | +62.5pp                                                                                                                                                                                                                                                |
| install (step-9 register, feature)                                   | 2026-06-06 | 11    | 100%                                                                                                                                      | 82%                                       | +18pp◇                                                                                                                                                                                                                                                 |
| [read-and-run-economy](read-and-run-economy/2026-12-28/benchmark.md) | 2026-12-28 | 3     | 3/3 (Claude, 1 run)                                                                                                                       | 3/3                                       | 0                                                                                                                                                                                                                                                      |

\* Baseline was 100% because the skill was **hurting** behavior (10% with-rule).
After fix, skill no longer degrades natural tool selection.

\*\* Same pattern: skill had stale "22+" text (script requires 24+) and `npx`
instead of global binary. 0% with-rule before fix. Fixed version matches
baseline.

\*\*\* Low delta is honest: baseline already handles destructive-op safety well
(8/10) via general caution culture. Skill's unique value is 2 technical protocol
details (background subagent dispatch with `run_in_background=true`, foreground
refusal for zero-downtime alias-switching). Not a weakness — reflects narrow
marginal value.

† facade-discipline has two grading axes. Primary drift prevention (keeping
logic out of facade body) is 100% / 100% — baseline SE intuition already blocks
obvious drift on telegraphed prompts. Strict category precision (`queries/` vs
`strategies/` vs `ops/` vs validator) is 100% / 58% — rule's unique value.
Baseline defaults to calling every extraction "a strategy" because that's the
only pattern visible in the codebase; rule teaches the three-way split and the
`registry.buildMergedFilter` / `api/errors.ts` conventions. The 58% is the
strict number shown.

iter-3 delta is +0pp honestly: the cosmetic-thinning anti-pattern is telegraphed
clearly enough in prompts that baseline catches it. iter-3 exists as documentary
/ counter-example value — a concrete clause to cite in PR review, and a
precedent that prevents over-literal reading of the iter-2 "≤20 lines per
method" clause. The loophole DID trip the agent in a live refactor; iter-3 makes
that failure explicit across sessions.

‡ dinopowers-chaining-rule is a cross-cutting text fix applied to all 10 wrapper
SKILL.md files. Phase 2 baseline subagent eval was skipped — the problem was
pre-confirmed by the existing `inject-wrapper-routing.sh` hook (same bypass
pattern, different tool surface) and a direct user report. Eval cases documented
in `evals.json` as reusable regression tests; verification was structural
(grep + markdownlint delta), not subagent-based.

‡‡ search-cascade (ripgrep overreach) used three-way eval: baseline (no rules,
44%), full-cascade-injected (9/9 misleading 100% — main agent's view, not what
subagents see), SUFFIX-only production-realistic (8/9 = 89% before fix). After
fix, SUFFIX-only reaches 9/9 (100%). The 100%‡‡ is the production-realistic
score against the actual hook-injected SUFFIX, not the misleading full-cascade
score. Methodology change: previous iterations measured rule wording quality;
this iteration adds the production injection path as a separate config to expose
gaps between documented rule and actually-injected subagent context.

· wave1-triggering: 30 eval cases × 3 simulated runs (baseline names-only,
with-rule OLD descriptions, with-rule NEW descriptions). Pre-fix had 16 HIGH

- 13 MED + 1 LOW; post-fix all 30 HIGH, 0 regressions. Δ = +14 confidence-class
  upgrades on dinopowers wrappers (removing "USE INSTEAD OF" meta-prefix), +1
  LOW→HIGH on data-driven-generation (concrete code-writing triggers added).
  Methodology limitation: simulator is Opus 4.7 itself (not the real Anthropic
  classifier) — confidence movement is the load-bearing signal, raw 100% is a
  methodology artifact.

·· wave2-restructure: no formal eval (would need 8+ subagent runs for per-skill
following eval). Hypothesis-driven mechanical restructuring: hoist critical
content above line ~50, extract long classification/anti-pattern blocks into
`references/`, replace soft "should" with MUST/STOP markers. Per-skill
following-eval scheduled as Phase 8 future work for the 3 most-used skills
(risk-assessment, executing-plans, optimize-skill).

¶ dinopowers-wrappers (description+hook): cross-cutting fix triggered by user
report "агент все еще предпочитает superpowers". First baseline (curated
18-skill list, no CLAUDE.md weighting) gave a misleading 100% — looked like no
fix needed. Re-ran with realistic context (full skill list + global CLAUDE.md
naming `superpowers:brainstorming`/`superpowers:test-driven-development` as
MANDATORY) and got the honest 40% baseline. Fix bundle: rewrote all 10
descriptions with "USE INSTEAD OF superpowers:X" lead, added Russian triggers to
all 9 (was: only `brainstorming`), removed self-defeating "Triggers when
superpowers:X would fire AND..." anti-marketing, removed "NOT for X — use
superpowers:Y directly" router exits. Added `UserPromptSubmit` hook
(`scripts/inject-main-session-routing.sh`) — the existing `PreToolUse(Agent)`
hook only saw subagent prompts, leaving main session unrouted. Added
`rules/wrapper-priority.md` to override global CLAUDE.md naming. Plugin 0.13.1 →
0.14.0.

△ tests-as-context (feature-creation): new agentic-only skill authored as part
of a feature implementation (DSL test chunks as enrichment for review / verify /
refactor / TDD). Per Phase 6 mandate ("Applies to feature-driven updates too —
eval cases and results MUST still be persisted"), 12 eval cases are persisted in
`evals.json` as ready-to-run regression artifacts; Phase 2 parallel
with-rule/without-rule subagent runs deferred to a follow-up eval session. Phase
1 AUDIT applied 4 inline fixes (F1 brace-expansion exclusion → must_not filter;
F2 cold-subagent preflight fallback probe; F3 dropped near-zero imports weight;
F4 single-element affectedFiles clarification). 5 recipes: tests-at-risk,
fixture-lookup, regression-archaeology, test-flakiness, spec-extraction.
Cross-language safety contract enforced. Consumer wrappers updated: dinopowers
test-driven-development (Step 2 split + fallback), requesting-code-review (Step
3a), verification-before-completion (Step 3a), receiving-code-review (Step 3a).
See `tests-as-context/benchmark.md` for the full eval design and next-session
run plan.

◇ install (step-9 register): feature-driven eval added with the new Step 9
(Register Project Alias, before first indexing; verify renumbered to Step 10).
Modest +18pp is honest — "register then defer indexing" is intuitive and the
MCP/CLI tool names are self-describing, so baseline already hits 82%. The
skill's unique value is the two conventions baseline cannot guess: alias
`_`-preservation (`my_cool-app`, not `my-cool-app`) and the firm
don't-index-during-setup boundary under an explicit "index now" request
(baseline ran `index_codebase` mid-setup). Also enforces CLI
`tea-rags projects register` over the `register_project` MCP tool, which is
unreachable before the post-setup restart. No fixes applied — all audit findings
A1–A5 passed with-rule (100%). Eval retained as a regression guard. See
`tea-rags-setup-install/benchmark.md`.

◈ expand-coverage: converts the `coverage-expander` **agent** into an agent-only
**skill** (`user-invocable: false`); the sub-agent stays as a thin entry point
that invokes it. Corpus = the 10 `coverage-expander` cases verbatim (regression
parity) + 4 new-capability cases (freshness reindex, corner-case discovery from
`coverage-final.json`, subagent+freshness, dead-code trap). Verbose v1 hit 14/14
with-rule on first eval (0 fixes); caveman compression (158→134 lines, −22%
chars, body `ultra` / description `full`, output contracts byte-exact) held
14/14 — no routing regression. No-rule baseline 21% is stricter than the
2026-04-01 coverage-expander baseline (100%): here the no-rule agent was free to
use `npx`/`grep`/`Read` and graded strictly against `NOT npx` / `NOT Read`; the
new-capability cases score +100pp because a no-rule agent never reindexes-first,
never reads the branch hit-maps, and falls into the dead-code shortcut trap
(`v8 ignore` / fake `as never` test). See `expand-coverage/benchmark.md`.

§ risk-assessment pair diagnostics: rare baseline-higher-than-with-rule
inversion. Old Phase 4 classification table lacked coupling/bug-attractor/
healthy-owner/feature-in-progress/boilerplate classes, so the skill _forced_
agents into neighbouring wrong labels (god module → Legacy debt, healthy owner →
Knowledge silo, feature-in-progress → Fragile, boilerplate → Oversized).
Unconstrained engineer intuition (baseline 100%) hit the right architectural
patterns naturally. After-fix skill matches baseline accuracy (100%) AND
provides consistent named classes with explicit disambiguators (`imports`,
`bugFixRate`, `ageDays`, `blockPenalty`) and a
`references/signal-interpretation.md` reference for pair diagnostics.
