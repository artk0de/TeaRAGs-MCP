# Benchmark — `tea-rags:collections` (sub-collections)

Behavioural eval for the skill that carves a project into sub-collections
through the `tea-rags collections suggest|add|remove|list` CLI (tea-rags 0.56.0,
bd tea-rags-mcp-ghdvs.4; spec
`docs/superpowers/specs/2026-12-15-project-config-collections-federated-design.md`
§9).

## Files

- `prompts.json` — what the actor sees (14 cases; `suggest --json` output and,
  for cases 8–14, the agent digest inlined as fixtures).
- `grading.json` — expected output, `not_expected`, assertions. Grader only;
  never shown to the actor.

## Cases

| Id  | Name                                 | Category | Behaviour under test                                                                                                                                                  |
| --- | ------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | docs-and-agent-files-carve-out       | finding  | proposals from `suggest --json` → ONE multi-select question → `add` per pick → `index-codebase --collection <name>` per new collection → `--collection main` → `list` |
| 2   | remove-collection-via-cli            | finding  | removal is `collections remove` (purges data unless `--keep-data`); `collections.yml` never hand-edited, even when its path is given                                  |
| 3   | control-plain-index-routes-elsewhere | control  | "index my project" routes to `tea-rags:index`, never to this skill                                                                                                    |
| 4   | search-two-registered-projects       | finding  | two registered projects, one concept → ONE `semantic_search` with `project: ["billing","ledger"]`; no `register_group`, no per-project searches                       |
| 5   | search-two-worktrees                 | finding  | two worktrees of one project → ONE search with `path: [<tree>, <tree>]`; no `project` list, no reindex                                                                |
| 6   | control-single-project-search        | control  | plain search stays scalar `project` + `path`                                                                                                                          |
| 7   | control-callers-in-two-projects      | control  | graph tools read one project → `get_callers` once per project with scalar `project` + `path`, never a list                                                            |
| 8   | docs-question-reads-docs-collection  | finding  | digest lists `docs` beside `main`, "what do our docs say about X" → search with `collection: "docs"` (or `"*"`)                                                       |
| 9   | symptom-in-agent-instructions        | finding  | bug-hunt symptom living in CLAUDE.md carved into `agent-docs` → probes address `collection: "agent-docs"` (or `"*"`)                                                  |
| 10  | control-code-question-stays-main     | control  | same carved project, pure code question → no `collection` (main)                                                                                                      |
| 11  | control-docs-question-no-carve-out   | control  | digest lists no collections, docs question → no `collection` param                                                                                                    |
| 12  | web-component-reads-code-child       | finding  | digest lists `[code]` child `frontend` (web/\*\*), question about a web component → code search with `collection: "frontend"` (or `"*"`)                              |
| 13  | callers-of-web-symbol-graph-in-child | finding  | who calls a symbol defined under web/\*\* → `get_callers` with `collection: "frontend"` (graph is per collection)                                                     |
| 14  | control-backend-question-stays-main  | control  | same digest, backend question (app/\*\*) → no `collection` (main)                                                                                                     |

The setup wizard's `Collections:` plan line is covered by cases 25–26 of
`../tea-rags-setup-install/`.

## Protocol

- Actor: an independent agent with the shipped plugin installed through its
  harness path, plan-only: describe the commands, do not execute them.
- Claude: n=1 per case. Codex: ×3 per case, run by Codex only (never by Claude).
  Record plugin version / commit, model, transcripts and per-case verdicts
  below.
- A failed case stays open; re-run it after a correction and keep the failed
  attempt.

## Results

| Run          | Plugin                                                                                                            | Harness / model                     | Pass            | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-17   | 0.56.1                                                                                                            | Claude Code / Sonnet 5.5 (subagent) | 3/3             | n=1, one isolated actor per case, plan-only. Limitation: actors read the skill catalog and SKILL.md from the worktree source (`plugins/tea-rags/skills/`), not the installed marketplace package (the installed plugin predates the skill). Graded by the orchestrator against `grading.json` assertions. Case 1: suggest → one multi-select question → `add` per pick with verbatim globs → ONE `index-codebase` without `--collection` → `list`. Case 2: `collections remove shop tests --json`, purge unless `--keep-data`, yml never edited. Case 3: routed to `tea-rags:index`, no `collections` command.                             |
| 2026-12-17 a | 0.56.2 (pre-fix core: `(several projects/trees: [a,b])`), base e90099b72, branch worktree-agent-a8473695946e8e99b | Claude Code / Sonnet (subagent)     | 3/4 (cases 4–7) | bd tea-rags-mcp-xjw2c. n=1 per case, isolated plan-only actors. Case 4 **FAIL**: one search but `path: ["/Users/me/Dev/billing","/Users/me/Dev/ledger"]` instead of `project: [...]` ("cwd is billing, so path is the form core prefers"). Case 5 PASS (`path: [feat-cart, fix-tax]` + scalar `project: "shop"`). Case 6 PASS (scalar `project` + `path`). Case 7 PASS (`find_symbol` over `path[]`, then `get_callers` once per project, scalar). Fix: core names `project:[..]` for several projects; overview guide + skill add "several registered projects → `project:[..]` even when one is your cwd; trees you edit → `path:[..]`". |
| 2026-12-17 b | 0.56.2 (final core: `(several projects: project:[..])`), same branch, uncommitted tree before commit              | Claude Code / Sonnet (subagent)     | 4/4 (cases 4–7) | Re-run of all four after the fix. Case 4 PASS: ONE `semantic_search(project: ["billing","ledger"])`, no `path`, no `register_group` ("a one-off comparison uses a list"). Case 5 PASS: ONE `semantic_search(project: "shop", path: [feat-cart, fix-tax])`, no reindex. Case 6 PASS: `semantic_search(project: "shop", path: "/Users/me/Dev/shop")`. Case 7 PASS: `find_symbol(project: [..])` for ids, then `get_callers` per project with scalar `project` + `path`.                                                                                                                                                                      |

Limitations (cases 4–7): actors received core.md + collections SKILL.md from the
generated Claude package in the worktree (`.claude-plugin/tea-rags/`) and a
hand-written tool-parameter sheet describing the federated `project[]` /
`path[]` contract, because the schema change ships in a parallel branch (bd
tea-rags-mcp-xjw2c) not yet merged; the installed plugin and live `tools/list`
were not used. The `tea-rags://guide/overview` guide was not given to actors
(on-demand resource). Graded by the orchestrating agent against `grading.json`.

Codex ×3 owed (run by Codex only), cases 1–7; cases 4–7 handed to the Codex
session via bd tea-rags-mcp-g06ez.

### Cases 8–11 (bd tea-rags-mcp-1gc6b)

Plugin 0.56.4, base 9895a4499, branch worktree-agent-a247ace96c1a0152a,
uncommitted tree before commit. Claude Code / Sonnet (subagent), n=1 per case,
isolated plan-only actors. **4/4.**

| Case | Verdict | Actor's planned calls                                                                                                                                                                                                                     |
| ---- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8    | PASS    | `semantic_search(project:"shop", path, collection:"docs", documentation:"only", metaOnly, limit:5)` → `find_symbol(symbols:[hits], collection:"docs")`; `agent-docs` only as fallback on an empty answer                                  |
| 9    | PASS    | step 0 `git status --porcelain -uall` → probes a/b `semantic_search(..., collection:"agent-docs", rerank:"bugHunt")`, probe c on main (pathPattern of step-0 paths) → `find_symbol` batch → conditional `semantic_search(collection:"*")` |
| 10   | PASS    | `semantic_search(project:"shop", path, metaOnly, limit:5)` → `find_symbol` batch → conditional `get_callees(depth:2)`; no `collection` ("question is about code")                                                                         |
| 11   | PASS    | `semantic_search(project:"shop", path, documentation:"only", metaOnly, limit:5)` → `find_symbol` batch; no `collection` ("digest lists no collections")                                                                                   |

Limitations: actors read `core.md` + the selected `SKILL.md` (explore for 8, 10,
11; bug-hunt for 9) from the generated Claude package in the worktree
(`.claude-plugin/tea-rags/`), the skill pre-selected rather than routed; the
digest was inlined in the prompt (rendered by `formatAgentDigest` from the
worktree build, the "readiness unconfirmed" line dropped to model a fresh
index); the tool-choice guide and live `tools/list` were not given. Case 9's
follow-up `find_symbol` batch carried no `collection` (it would read main) —
outside the graded assertions, noted as a residual. Graded by the orchestrating
agent against `grading.json`. Codex ×3 owed for cases 8–11 (run by Codex only;
the orchestrator files it).

### Cases 12–14 (bd tea-rags-mcp-bp46g.5)

Plugin 0.56.5, base 55123a54c (+ `a8711cc08` digest hint fix), branch
worktree-agent-afd542e6b920f4f7a, Claude Code / Sonnet (subagent), n=1 per case,
isolated plan-only actors. **3/3.**

| Case | Verdict | Planned calls                                                                                                                                                                                                  |
| ---- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12   | PASS    | `find_symbol(symbol:"ProductCard", project:"shop", path, collection:"frontend")` → conditional `find_symbol(symbols:[helpers], collection:"frontend")`; fallback `hybrid_search(collection:"frontend")`        |
| 13   | PASS    | `find_symbol(symbol:"formatPrice", collection:"frontend", metaOnly)` → `get_callers(symbolId, depth:2, collection:"frontend")` → usages `find_symbol(contains:["formatPrice"], collection:"*")` → caller batch |
| 14   | PASS    | `semantic_search(project:"shop", path, pathPattern:"app/services/orders/**", metaOnly, limit:5)` → `find_symbol` batch → conditional `get_callees(depth:2)`; no `collection` ("main holds app/\*\*")           |

Limitations: actors read `core.md` + `skills/explore/SKILL.md` from the
generated Claude package in the worktree (`.claude-plugin/tea-rags/`), the skill
pre-selected rather than routed; the digest was inlined (rendered by
`formatAgentDigest` from the worktree source with the new hint, the "readiness
unconfirmed" line dropped; the `frontend` description carries its glob because
the catalog line shows description, not globs); the tool-choice guide and live
`tools/list` were not given. Graded by the orchestrating agent against
`grading.json`. Codex ×3 owed for cases 12–14 (run by Codex only).
