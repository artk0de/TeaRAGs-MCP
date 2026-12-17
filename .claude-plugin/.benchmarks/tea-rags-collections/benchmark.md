# Benchmark — `tea-rags:collections` (sub-collections)

Behavioural eval for the skill that carves a project into sub-collections
through the `tea-rags collections suggest|add|remove|list` CLI (tea-rags 0.56.0,
bd tea-rags-mcp-ghdvs.4; spec
`docs/superpowers/specs/2026-12-15-project-config-collections-federated-design.md`
§9).

## Files

- `prompts.json` — what the actor sees (7 cases; `suggest --json` output inlined
  as a fixture).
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
