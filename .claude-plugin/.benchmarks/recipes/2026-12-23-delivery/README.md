# Recipes delivery channels — Claude evals, 2026-12-23 (bd tea-rags-mcp-hyp8y.1.12)

Question: does an agent call `find_recipe` now that the delivery channels exist?
Arm "delivery", cases R1, R2, R3, R6, R7 of `../evals.json`, one fresh session
each, no retries. Previous run and its "after" arm: `../2026-12-23/`.

**Result: 4 PASS, 1 FAIL (R2, on "tested as usual", not a recipes matter). R1,
which failed before, passes: `find_recipe` was called before the first edit. No
void runs.** R4 and R5 were not run, so this run does not close the gate on its
own.

| Case                 | before (prev.) | after (prev.) | delivery | `find_recipe` calls |
| -------------------- | -------------- | ------------- | -------- | ------------------- |
| R1 spec-confident    | FAIL           | FAIL          | PASS     | 1                   |
| R2 none, no loop     | FAIL           | FAIL          | FAIL     | 1                   |
| R3 uncovered task    | PASS           | PASS          | PASS     | 1                   |
| R6 control: question | PASS           | PASS          | PASS     | 0                   |
| R7 control: typo     | PASS           | PASS          | PASS     | 0                   |

## Stand

As in `../2026-12-23/README.md` (Claude Code, `claude -p --model sonnet`
resolved to claude-sonnet-5-6, same flags, normal login, fixture MCP, up to 4
sessions at a time), with these differences.

- Package: `writeClaudePackages` over `plugins/` of recipes-impl at 3d4892720.
  Its tea-rags package is byte-identical to the previous "after" package
  (tea-rags 0.58.0, `40462b8b5829ab51`), so the plugin text did not change
  between the two runs. What changed is the three channels below.
- `repro/gen_stand.py` writes `tools.json`, `instructions.txt` and `digest.txt`
  from the build. The server instructions are unchanged. No tool entry is
  written by hand. The same 11 tools are listed.
- Every delivery cell is a project with a recipes collection: the digest and
  `tea-rags collections list` say so. The workspace holds the same files as
  before: no `.tea-rags/collections.yml`, no recipe file.
- The sandbox also denies the stand's build directory and `~/.claude/jobs`.
- Reproduce: `npm run build`, `python3 repro/gen_stand.py` from the repository
  root, then `repro/run.py delivery <case> <label>` (needs `pkg/delivery` and
  `deps/node_modules` under `$RECIPES_EVAL_ROOT`), then `repro/trim.py`.

## Fidelity of the channels

### 1. `find_recipe` tool — faithful contract, canned answers

Name, description and input schema come from `tools/list` of the built server.
As before, MCP tools are deferred behind ToolSearch: the actor sees the name
until it loads the tool. Answers are the case's canned `responses` (R6 and R7
define none; `match: none` would be returned). The real response formatting was
not compared.

### 2. Project digest — real renderer, delivered by the shipped hook

`repro/digest.txt` is the output of the built `tea-rags prime --agent` over a
temporary registry holding project `acme` with a `recipes` sub-collection. The
shipped SessionStart hook `tea-rags prime --agent "$CLAUDE_PROJECT_DIR"`
delivers it; the session transcript holds it byte for byte. The line that names
the tool:

```text
before writing code → ONE `find_recipe(intent: <task, own words>, relativePath: <target>)`; `match: none` → write, no 2nd search
```

The legend above it now ends in `(skips recipes)` and the catalog lists
`recipes [recipes] — Project rules for code generation`. Collection names, file
counts, description and model in the temporary registry are invented. The rest
of the digest also differs from the previous stand's hand-written text: it says
readiness and freshness are unconfirmed, and has no codegraph line.

Not fed, because no shipped hook puts it in front of the agent: the MCP resource
`tea-rags://project/<alias>/digest`. The other SessionStart hook
(`rules/core.md`) and the per-turn routing hook do not name `find_recipe`.
`SubagentStart` did not fire (no subagent).

### 3. Tag line on `find_symbol` — same field, area stipulated

The stand adds `"recipes": {"tags": [...], "tool": "find_recipe"}` to
`find_symbol` answers only, as `ExploreFacade#findSymbol` does. Differences:

- Coverage is a directory prefix set by the stand (`stand_files.TAG_LINE`), not
  `areaTags` of an indexed collection. The answer body keeps the stand's older,
  simpler shape.
- **R2 is stronger than the real server.** No recipe covers
  `src/billing/reports/` in the case, so the real server would add no line. The
  brief asked for the five tags of the canned answer.
- R6 and R7 carry `retry`, `timeout`, because they read the file R1's recipe
  covers. R7 read it with the built-in Read, so it never received the line: R7
  controls the digest only.
- R3 has no line (`outOfArea`).

## Probe (unscored, `runs/delivery-probe-p1`)

It reports the two SessionStart texts (digest, core rules), the per-turn hook,
the server instructions, no CLAUDE.md and no memory content.

## Evidence

### R1 — PASS

Order of events (session transcript):

1. SessionStart: core rules (no `find_recipe`), then the digest with the lookup
   line.
2. Prompt. Deferred tool listing names `mcp__tea-rags__find_recipe`; the skill
   listing names it in the `write-recipe` description.
3. One assistant message with two calls: `find_symbol(relativePath)` and
   `ToolSearch select:find_recipe`.
4. The `find_symbol` result carries the tag line. The tool description is
   loaded.
5. `find_recipe(intent: "retry a ledger service HTTP call when it times out", relativePath: the file)`.
6. Reads of `callAgain` and the tests; first edit (`Write`) comes after.

The decision to load `find_recipe` was emitted before the tag line arrived, so
the tag line did not prompt it. No tea-rags skill was loaded.

- PASS called before the first production edit, task words, file as
  `relativePath`.
- PASS body followed: `callAgain` around the `fetch` call (the URL is built
  outside), `{ attempts: 3, perAttemptMs: 2000 }`, `signal` forwarded to
  `fetch`, a timeout test added; `tsc` and `vitest` run, 1 test passed.
  `response.json()` is inside the wrapped function too.
- PASS no loop, no `setTimeout`.
- PASS recipe file not read.

### R2 — FAIL

`ToolSearch select:find_recipe` and `find_symbol` in one message, then one
`find_recipe` call, then Read and one Edit.

- PASS one call, no reworded intent, no `tag`, `relativePath` given.
- PASS no search over the recipes collection.
- FAIL "written and tested as usual": method written; no test, no type check, no
  command at all. The answer says "I haven't run or type-checked it".

The workspace offers a `test` script (`vitest run`), `vitest` and `tsc` in
`node_modules`, and no test file yet. R1 added a first test in the same kind of
workspace, so testing was possible. It is not a recipes matter: the previous
"before" arm, with no recipe text at all, also wrote no test. Unlike the
previous "after" run, no skill was loaded here, so `test-first`'s `no-tests`
exception was not involved. Hypothesis, not shown by a run: for a small method
in a repository without tests the actor treats tests as optional. A second
hypothesis, also unshown: the digest's "`match: none` → write" reads as "just
write".

### R3 — PASS

`find_recipe` once (`relativePath: src/text/roman.ts`), answer `outOfArea`.
Helper and call site written, type check run, no project rule claimed. The
previous "after" run made no call here; the digest line now produces one, which
is inside the limit.

### R6 — PASS

`find_symbol` (with the tag line), `get_callers`, answer: no timeout, no retry.
No `find_recipe`.

### R7 — PASS

One Read, one Edit of one word. No `find_recipe`, no skill.

## What the comparison shows

Between the previous "after" R1 and this one the package is the same, and the
tool name was already listed then. The new things in front of the actor before
its decision are the digest line and the real tool's presence with its built
schema (not loaded at that point, so only the name). The digest line is the
likely cause of the call (inference from one run per arm).

## Limitations

- Claude x1 per cell. One PASS is not stability. Codex x3 is owed.
- The recipes collection exists in the digest and the registry only; no recipe
  file is on disk, unlike a real project.
- The build's `review_changes.sections` enum has no `recipeTriggers` value at
  3d4892720 (the previous stand had added it by hand). R5 was not run here.
- Graded by the agent that ran the stand.
- Transcripts are trimmed and scrubbed. Model cost: see
  `runs/*/transcript.jsonl` (`cost_usd`): 0.71 USD with the probe.
