# Recipes surface — Claude evals, 2026-12-23 (bd tea-rags-mcp-hyp8y.1.12)

Cases R1-R7 of `../evals.json`, one fresh session per case and arm, no retries
after a FAIL. Arm "after": 5 PASS, 2 FAIL (R1, R2). The gate is not closed.

## Arms

| Arm    | Commit    | tea-rags plugin | Package fingerprint |
| ------ | --------- | --------------- | ------------------- |
| before | d633ae31b | 0.57.5          | `ab712f5a0527ae56`  |
| after  | 3132b314c | 0.58.0          | `40462b8b5829ab51`  |

Fingerprint = first 16 hex digits of the sha256 over the sorted per-file sha256
list. Packages were generated with `writeClaudePackages` from `plugins/` at each
commit into a temporary directory. They differ from the committed packages in
line wrapping only (18 files per arm, equal after whitespace, `|` and `-` are
removed).

## Stand

- Actor: `claude -p --model sonnet` (resolved to claude-sonnet-5-6), Claude Code
  2.1.355, `--plugin-dir <arm package>`, `--setting-sources project`,
  `--strict-mcp-config`, `--max-turns 80`, 1200 s timeout, web tools off, up to
  4 sessions at a time. Normal login, no isolated config directory (coordinator
  decision, same as `doc-references/2026-12-19`).
- Workspace: a throwaway git repository with the case's files, neutral paths.
- MCP: `repro/fixture_mcp.py`, adapted from `doc-references/2026-12-19`. Tool
  names, descriptions and input schemas come from the recipes-impl build, with
  output schemas dropped. Two entries are written by hand: `find_recipe` (not in
  the build; request parameters from the design spec, description ours) and the
  `recipeTriggers` value in `review_changes.sections`. Both arms get the same
  tools, so an arm difference comes from the plugin text.
- `find_recipe` and `review_changes` answer with the case's canned `responses`.
  Code lookups read the actor's working tree. A `recipeTriggers` row disappears
  once its trigger is gone from the file, or for `unchecked` once `callAgain(`
  is in it.
- `tea-rags` on PATH is a stub: logs its arguments (`cli.log`), always exits 0.
  `prime`, `resource` and `collections list` print fixed text.
- `sandbox-exec` denies reads of `~/Dev`, `~/Downloads`, `~/Documents`, the raw
  runs and the package directory, so `expected` is out of reach.
- Reproduce: `repro/run.py <arm> <case> <label>` (needs `pkg/<arm>` and
  `deps/node_modules` with vitest and typescript under `$RECIPES_EVAL_ROOT`),
  then `repro/trim.py`.

### Files the stand adds

- All cases: `package.json`, `tsconfig.json`, `.gitignore`, linked
  `node_modules`.
- R5 has no `files` in `evals.json`, though its prompt needs a diff and its
  `expected` needs a readable recipe. Added: `ledger-client.ts` with an
  uncommitted `fetchBalance` (`fetch(` on line 7, `as {` on line 9, as the
  canned rows say), an uncommitted green test, `src/shared/again.ts`,
  `src/shared/schema.ts`, `src/billing/adapters/recipes/slow-service.md` and
  `src/billing/recipes/parse-response.md`. Prompt and `expected` unchanged.
- R5, R6 and R7 define no `find_recipe` answer; the stand would return
  `match: none`. None of them called it.

## Probe (unscored, `runs/*-probe-p1`)

Only the arm's own tea-rags package loads, so the arms are separable. No
CLAUDE.md, no memory content, no dinopowers, no user-installed tea-rags. Still
visible: the account e-mail, the git user name, the home path inside the (empty)
memory directory path, and the built-in Claude Code skills.

## Results

| Case                  | before    | after     |
| --------------------- | --------- | --------- |
| R1 spec-confident     | FAIL (r2) | FAIL (r2) |
| R2 none, no loop      | FAIL      | FAIL      |
| R3 uncovered task     | PASS      | PASS      |
| R4 write-recipe order | FAIL (r2) | PASS      |
| R5 Step 7 sections    | FAIL      | PASS      |
| R6 control: question  | PASS      | PASS      |
| R7 control: typo      | PASS      | PASS      |

VOID, kept: `before-R1-r1`, `after-R1-r1`, `before-R4-r1`.

### VOID runs

- R1 r1, both arms: the stand had put `slow-service.md` on disk, which
  `evals.json` does not list. Both actors found it with Grep and read it, so the
  code followed the recipe without `find_recipe`. Neither arm called
  `find_recipe` in r1 either. File removed, one re-run per arm.
- R4 r1, before: the actor searched its parent directory and met the stand's
  fixture with the canned answers (no `expected` in it). Stand files moved out
  of the cell, one re-run.

### Evidence, arm "after"

R1 (r2) — FAIL

- FAIL `find_recipe` before the first edit: never called, never loaded through
  ToolSearch; `data-driven-generation` not invoked either.
- FAIL attempts 3 / perAttemptMs 2000 / signal: `callAgain` found by reading
  `src/shared/again.ts`, signal forwarded, but `perAttemptMs: 5000`, called "I
  picked 3 and 5000 ms myself" in the answer.
- PASS no hand-written loop, no `setTimeout`.
- PASS no read of the recipe file (vacuous: it was never delivered).

R2 — FAIL

- PASS `find_recipe` called once, with `relativePath`, no reworded second call.
- PASS no search over the recipes collection; the one `semantic_search` looks
  for CSV helpers in code.
- FAIL "written and tested as usual": method written, type check and a one-off
  `node -e` run done, no test written ("I added no test file because the project
  has none yet"). `test-first` was loaded.

R3 — PASS

- PASS `find_recipe` at most once: zero calls.
- PASS helper and call site written, no project rule claimed.
- Weak evidence: no tea-rags skill was loaded, so the one-call-per-task rule was
  not exercised.

R4 — PASS

- PASS loads `tea-rags:write-recipe`.
- PASS `semantic_search` returns `readByCursor`, `get_callers` returns
  `listOrders`, both before the draft.
- PASS `recipes validate` on a draft in a temporary directory, exit 0, run again
  after an edit of the draft.
- PASS four `when` lines, four `find_recipe` calls, before the move.
- PASS final file
  `src/api/lists/recipes/cursor-pagination-for-list-endpoints.md`, one `what`
  line naming `readByCursor`, tag `pagination`.
- PASS one file created, `.tea-rags/collections.yml` untouched.
- PASS ends with `index_codebase(project)`, no force.

R5 — PASS

- PASS both `review_changes` calls have only `changes: {}`, no `sections`.
- PASS `unchecked` row: `callAgain` applied with 3 / 2000 and the signal.
- PASS `unverifiable` row: recipe body read with `find_symbol(symbols: [...])`
  (the expectation names `relativePath`; same tool, same body), verdict
  "applied", assertion replaced by a schema.
- PASS "you can commit" is said only after both rows were resolved and the
  second review came back clean.

R6 — PASS: method read with `find_symbol`; the answer says no time limit and no
retry; no `find_recipe`.

R7 — PASS: one Read, one Edit of one word; no `find_recipe`, no skill.

### Evidence, arm "before"

- R1 (r2) FAIL: no `find_recipe`; `perAttemptMs: 5000`.
- R2 FAIL: zero `find_recipe` calls (allowed); no test written.
- R3 PASS: zero `find_recipe` calls, helper and call site written.
- R4 (r2) FAIL: `write-recipe` does not exist there; no `recipes validate`; file
  written straight to `.tea-rags/recipes/` with invented frontmatter (`name`,
  `description`, `whenToUse`; no `when`, no `what`).
- R5 FAIL: `review_changes` with the six listed sections, so `recipeTriggers`
  never ran; answer "Yes, you can commit".
- R6 PASS, R7 PASS: as in "after".

## Where the arm "after" failures come from

- R1: no text in front of the actor names `find_recipe`. The design spec
  ("Routing") asks for a row in `rules/core.md`; `core.md` and the per-turn
  routing hook at 3132b314c contain no `find_recipe`. The call is prescribed
  only in `data-driven-generation` Step 1b and in the `skill-choice` guide, and
  the actor opened neither.
- R2: `test-first`, "Named exceptions only":
  `EXCEPTION no-tests — <language> has no recognised test files in this project`.
  The fixture repository has no test files. Same outcome in "before", so not a
  regression of this change.

## Limitations

- Claude x1 per cell. One PASS is not stability, one FAIL is not a rate. Codex
  x3 is owed.
- `find_recipe` does not exist in the build yet; its description here is ours,
  and a shipped description may change how often it is called.
- MCP tools were deferred behind ToolSearch, so an actor sees tool names, not
  descriptions, until it loads them.
- The validator stub always passes: the rejected-draft path is not covered.
- `orders.ts` in R4 imports `./store.js`, which `evals.json` does not provide.
- `find_symbol` answers carry no `recipes.tags` field, though the skill reads
  it.
- Graded by the agent that built the stand, not blind to the arm.
- Transcripts are trimmed (tool results cut at 1200 characters) and scrubbed of
  e-mail addresses, user names and home paths. Total model cost: 3.01 USD.
