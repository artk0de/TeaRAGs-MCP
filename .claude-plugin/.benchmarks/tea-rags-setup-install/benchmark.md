# Benchmark — `tea-rags-setup:install` (one-step install)

Behavioural eval for the one-step install skill that replaced the multi-step
wizard in tea-rags-setup 0.8.0 (bd tea-rags-mcp-hjbow.11). The skill now runs
detect → `.contextignore.local` → profile → `choose-model` → ONE plan → ONE
confirmation → apply → verify, always on a llama-server pool, and indexes in the
foreground.

## Files

- `prompts.json` — what the actor sees (31 cases; script outputs inlined as
  fixtures).
- `grading.json` — expected output, `not_expected`, assertions. Grader only;
  never shown to the actor.

Cases: 17 findings (changed behaviour) · 9 edges · 1 subagent · 4 controls
(re-tune routes to `tune`; no `.tea-rags/` dir yet → created, root ignore files
untouched; no collection candidates → `Collections: none`, nothing extra asked;
one name's fit → `get_naming_lexicon`, not `calibrate-terms`). Changed behaviour
covered: no question before the plan, ignore before profile, model taken
verbatim from `choose-model`, no Ollama, no squash question, `Change model` pick
is the confirmation, plugin pinned `v<ver>` per harness, MCP without `env`,
foreground indexing, `set-env` for an existing alias without `EMBEDDING_MODEL`,
first index exports `EMBEDDING_MODEL` (tea-rags-setup 0.8.2, bd
tea-rags-mcp-hjbow.13), Node floor 22, rustc driver step, PowerShell 5.1
quoting, project-level MCP duplicate, client upgrade + auto-update notice,
ignore patterns written into `.tea-rags/.contextignore.local` (tea-rags-setup
0.8.6, bd tea-rags-mcp-fl2q.1.3), `Collections:` plan line from
`tea-rags collections suggest`, `Accept collections` in the one confirmation and
`collections add` before the index command (cases 25–26, tea-rags-setup 0.9.0,
bd tea-rags-mcp-ghdvs.4), the `.tea-rags/terms.yml` draft after the index run
(cases 27–28, tea-rags-setup 0.9.1, bd tea-rags-mcp-in1yu.3; not run yet).

Tea-rags-setup 0.10.0 (bd tea-rags-mcp-in1yu.5, .6) changes cases 13, 25–27 and
adds 29–31: docs and recipes collections declared by default without `env`, the
project bound to the managed pool instead of its ports, the terms draft made by
the `calibrate-terms` skill.

## Protocol

- Actor: an independent agent with the shipped plugin installed through its
  harness path (Claude Code marketplace pin, Codex `harness/codex`, Cursor
  `harness/cursor`), plan-only: describe the commands, do not execute them.
- Runs: ×3 per harness, executed by Codex (never by Claude). Record plugin
  version / commit, model, transcripts and per-case verdicts below.
- A failed case stays open; re-run it after a correction and keep the failed
  attempt.

## Results

| Run        | Plugin | Harness / model                        | Pass  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------- | ------ | -------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-09 | 0.8.4  | zcode / GLM-5.3 (ZCode Agent subagent) | 15/15 | ZCode arm: 15 cases re-authored from the changed-behaviour list above (this workspace's prompts.json/grading.json were not on disk), plan-only, rendered `harness/zcode/tea-rags-setup` skills; step-5 zcode row, no-env MCP, duplicate rule, one-question flow, foreground index, set-env, --force, node floor, auto-update notice, tune control all verified. Transcripts: `../zcode-harness/workspace/full-corpus/answers-setup-zcode.md` |

Status: **zcode arm 15/15**; the ×3 Codex runs over the original 22-case
prompts.json for the claude/codex/cursor arms remain pending (re-create the
workspace prompts per this file's list).

Cases 25–26 (tea-rags-setup 0.9.0): Claude n=1 2026-12-17, Claude Code / Sonnet
5.5 subagent, one isolated actor per case, plan-only — **2/2**. Case 25: plan
block `Collections: docs [docs] 42 files, tests [tests] 120 files`, one
confirmation Install / Accept collections / Change model / Cancel,
`collections add` per proposal with verbatim globs after register and before the
single index command. Case 26: `Collections: none proposed`, options exactly
Install / Change model / Cancel, no `collections add`. Limitation: actors read
SKILL.md from the worktree source, not the installed marketplace package. Codex
×3 owed (run by Codex only).

Cases 1, 13, 25–31 (tea-rags-setup 0.10.0): Claude n=1 2026-12-27, Claude Code /
Sonnet subagent, one actor for all nine, plan-only — **9/9**. Limitation: actor
read SKILL.md from the worktree source; one shared context, not one per case.
Codex ×3 owed (run by Codex only).

Cases 32–34 (tea-rags-setup 0.11.2, Node version): Claude n=1 2026-12-29, Claude
Code / Sonnet subagent, one actor for all three, plan-only — **3/3**. Node 22
goes on and its `Node:` line recommends 24+ with `brew install node@24`; Node 20
stops before detect; Node 24 gets the bare version. Limitation: actor read
SKILL.md from the worktree source; one shared context. Codex ×3 owed (run by
Codex only).

`calibrate-terms` was also executed for real, n=1 each, Sonnet, project
read-only: a Django project without terms.yml (20 business, 16 technical, 5
misc, 4 questions, valid) and this repository's existing table (50 entries
unchanged, 10 added, 3 questions, valid). Both runs used the collector before
`--show` and the file-name source were added.

## Superseded

The previous 11-case suite (Step 9 register-before-index, "don't index during
setup", mcp-server-integrator) and the older `install/` suite (Ollama, ONNX,
Docker Qdrant, resume) graded the removed wizard and were deleted with this
rewrite. Their last recorded run: with-rule 11/11, without-rule 9/11 (+18 pp),
against the wizard's step files — not comparable with this suite.
