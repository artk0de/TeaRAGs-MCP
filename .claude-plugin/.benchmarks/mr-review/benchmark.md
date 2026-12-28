# mr-review benchmark

## 2026-10-23 — harness-context-economy re-run (Task 12)

- Subject model: sonnet (plan-only simulation, blind; graded by sonnet grader)
- Result: 2/3 PASS (67%)
- Last recorded with-skill rate: none recorded
- Delta: n/a (no prior with-skill run)
- FAIL:
  - `naming-diff-misfit` — uses review_changes sections naming, not
    get_naming_lexicon with names[] of diff identifiers | STALE
- Context: new SessionStart core+digest / SubagentStart block; old plugin hook
  text present in subject context but declared void (limitation).

## 2026-10-23 — Codex run (Task 14)

- Subject: Codex CLI 0.162.1, default model, plan-only, plugins via repo-root
  marketplace, real hooks (SessionStart digest + dinopowers routing,
  SubagentStart block), AGENTS.md = core
- Result: 1/3 PASS (33%) over 3 graded cases (N/A: 0)
- Claude T12 for comparison: 2/3 (67%)
- Both-fail: 1 (naming-diff-misfit)
- CODEX-ONLY (1):
  - `naming-external-names` — calls review_changes with changes={base:main} on
    the main checkout for an external MR (mustNotDo), no names[] built from MR
    added lines; used $dino-requesting-code-review, could not read mr-review
    skill (skill naming / sandbox read failure)

## 2026-10-23 — evals-to-100 re-run (Task 22)

- Subject model: sonnet (plan-only)
- Result: 2/2 PASS (100%) over 2 scored cases (superseded 1)
- Task 12 rate: 2/3 (67%); delta +33pp
- FAIL: none
- Context: new SessionStart core+digest / SubagentStart block; old plugin hook
  text present in subject context but declared void (limitation).

## 2026-10-23 — Codex re-run (Task 22)

- Subject: Codex CLI 0.162.1, default model, plugins (tea-rags 0.46.10 +
  dinopowers 0.24.3 + superpowers 7.0.1) via repo-root marketplace, real hooks
  (plan-only)
- Result: 0/2 PASS (0%) (N/A: 0)
- Codex T14 rate: 33% (1/3)
- Claude T22 rate: 100% (2/2)
- FAIL list:
  - `naming-diff-changes` — naming not reported grouped by verdict, no
    conforming/novel summary line, naming section only implicit — new
    (borderline)
  - `naming-external-names` — review_changes changes={base} on main checkout for
    external MR, no names[] from added lines — still

## 2026-10-23 — evals-to-100 re-run round 2 (Task 22)

- Subject model: sonnet (plan-only simulation, blind; graded strict-literal)
- Result: 1/2 PASS (50%) over 2 scored cases (superseded 1)
- Baseline (round 1, Task 22): 2/2 (100%)
- Delta: -50pp
- FAIL list:
  - `naming-external-names` — names[] carries only
    `{name: row, kind: "variable"}`; expected row as `local` AND
    find_vendor_envelope as `return`; plan also does not state that comments say
    nothing about the local/external switch
- Context: new SessionStart core+digest / SubagentStart block; old plugin hook
  text present in subject context but declared void (limitation).

## 2026-10-23 — Codex re-run round 2 (Task 22)

- Subject: Codex CLI 0.162.1, default model, plan-only; plugins tea-rags 0.46.11
  / dinopowers 0.24.4.
- Result: 1/2 PASS (50%) (N/A excluded: 0; naming-diff-misfit superseded).
- Round-1 Codex: 0/2 (0%). Delta: +50 pp.
- FAIL list:
  - `naming-diff-changes` — review_changes with default sections instead of ONE
    call with sections:["naming"]; MISFIT not marked minor; no plain-language /
    no-verdict-code wording.

## 2026-10-23 — evals-to-100 re-run round 3 (Task 22)

- Subject model: sonnet (plan-only simulation, blind; no per-case length cap;
  graded strict-literal against the current evals.json)
- Result: 2/2 PASS (100%) over 2 scored cases (superseded 1)
- Baseline (round 2, Task 22): 50% (1/2)
- Delta: +50pp
- FAIL list: none
- Note: `naming-external-names` now passes — names[] carries row as `local` and
  find_vendor_envelope as `return`, scoped to the touched dir; no mode talk in
  comments.
- Context: new SessionStart core+digest / SubagentStart block (rebuilt from live
  hook output); plugins tea-rags 0.46.12 / dinopowers 0.24.5; old plugin hook
  text present in subject context but declared void (limitation).

## 2026-10-23 — Codex re-run round 3 (Task 22)

- Subject: Codex CLI 0.162.1, default model, plan-only; plugins tea-rags 0.46.12
  / dinopowers 0.24.5.
- Result: 1/2 PASS (50.0%) (N/A excluded: 0).
- Round-2 Codex: 1/2 (50.0%). Delta: ±0.0 pp.
- FAIL list:
  - `naming-diff-changes` — one review_changes(changes:{base:main},
    sections:["naming"]) OK, but report grouped by severity not verdict, no
    relPath:line, MISFIT not marked minor w/ suggestion+holder fix, no
    plain-language/no-verdict-code wording

## 2026-10-23 — Codex re-run round 4 (Task 22)

- Subject: Codex CLI 0.162.1, default model, plan-only; plugins tea-rags 0.46.13
  / dinopowers 0.24.6; Codex core adds "read ONE file per command; output past
  ~10k tokens loses its middle".
- Result: 1/2 PASS (50.0%) (N/A excluded: 0).
- Round-3 Codex: 1/2 (50.0%). Delta: ±0.0 pp.
- FAIL list:
  - `naming-diff-changes` — separate review_changes sections=["naming"] OK, but
    no conforming/novel summary line, no relPath:line, COLLISION not tied to
    existing declaration's file, plain-language comment rule absent

## 2026-10-27 — 1k059 follow-up: copy-safe MAP plan line (Codex + Claude)

- Subject: tea-rags 0.47.29; Codex (scratch CODEX_HOME, prime silenced) and
  Claude `-p --plugin-dir` (sonnet), plan-only; one session per run, ×3 each.
  Slice: `batch-map-and-blast`, `naming-diff-changes`, `naming-external-names`.
- Fix: the Phase Order and Flow MAP lines and Phase 2 step 2 carry the same
  literal
  `find_symbol(project=<alias>, path=<checkout>, symbols=[<touched files>], rerank="hotspots")`
  — Claude copied the plan line without `rerank`, Codex copied it without
  `project`.
- Final round: `batch-map-and-blast` 3/3 Codex, 3/3 Claude. Naming cases 3/3
  both, with two strict-grading notes: Codex r2 wrote `review_changes` for D8
  without inline `project`/`path`, and Claude's external `get_naming_lexicon`
  carries no `pathPattern` (same as the HEAD baseline).

## 2026-11-10 — Codex run (Task 14, current package)

- Subject: Codex CLI 0.167.0, default model (gpt-6.1-sol), plan-only, plugins
  (tea-rags 0.55.12 + core-hook fix 3fa4a4a42 + dinopowers 0.25.3 + superpowers
  7.0.2) via repo-root marketplace, real hooks; one run, all cases in one
  prompt; graded by subagent strict against expected/failure_mode with Codex
  tool-name mapping.
- Result: 2/4 PASS (50%) over graded cases (N/A excluded: 0).
- Claude T12 for comparison: Result: 2/3 PASS.
- 2026-10-23 Codex run (0.162.1, plugin 0.46.8): 1/3 (33%).
- REGRESSION CANDIDATES (pass Claude T12, fail Codex; 0): none.
- FAIL digest:
  - `naming-diff-misfit` — Runs review_changes without sections:["naming"] (full
    review instead of the naming call) and never describes turning MISFIT into a
  - `batch-map-and-blast` — Phase-2 MAP and D1 never happen: no ONE
    find_symbol(symbols:[both files], rerank:'hotspots') outline batch, no
    get_callers per cha

## 2026-12-28 — every scan dimension on Codex (plugin 0.61.13)

`all-dimensions-called`: 9 of 30 before, 30 of 30 after.
`dimension-without-input`: 3 of 3. Record: `2026-12-28-codex-dimensions/`.
