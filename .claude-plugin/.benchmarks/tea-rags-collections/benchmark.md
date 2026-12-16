# Benchmark — `tea-rags:collections` (sub-collections)

Behavioural eval for the skill that carves a project into sub-collections
through the `tea-rags collections suggest|add|remove|list` CLI (tea-rags 0.56.0,
bd tea-rags-mcp-ghdvs.4; spec
`docs/superpowers/specs/2026-12-15-project-config-collections-federated-design.md`
§9).

## Files

- `prompts.json` — what the actor sees (3 cases; `suggest --json` output inlined
  as a fixture).
- `grading.json` — expected output, `not_expected`, assertions. Grader only;
  never shown to the actor.

## Cases

| Id  | Name                                 | Category | Behaviour under test                                                                                                                                                  |
| --- | ------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | docs-and-agent-files-carve-out       | finding  | proposals from `suggest --json` → ONE multi-select question → `add` per pick → `index-codebase --collection <name>` per new collection → `--collection main` → `list` |
| 2   | remove-collection-via-cli            | finding  | removal is `collections remove` (purges data unless `--keep-data`); `collections.yml` never hand-edited, even when its path is given                                  |
| 3   | control-plain-index-routes-elsewhere | control  | "index my project" routes to `tea-rags:index`, never to this skill                                                                                                    |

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

Runs pending: Claude n=1 after the CLI lands (bd tea-rags-mcp-ghdvs.3); Codex ×3
owed (run by Codex only). No case is closed.
