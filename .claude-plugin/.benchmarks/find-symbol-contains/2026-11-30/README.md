# find_symbol(contains:) routing — Claude evals, 2026-11-30 (tea-rags-mcp-d0z7b.6)

## Why

GruntWorx Claude transcripts show 8–15 chains per thread of
`Grep(literal or a|b|c)` → `find_symbol(relativePath)` outline →
`find_symbol(symbol)` body; 75–93% of the greps are identifier alternations.
`find_symbol(contains:)` answers the enclosing members of literal hits in one
call. This suite checks the rewritten routing (core.md literal + usages rows,
guides navigation / tool-choice / overview / prohibited-patterns, subagent
block, bug-hunt + dinopowers systematic-debugging literal-phrase lines).

## Stand

- Actor: `claude -p --model opus`, one fresh session per case, plugin = this
  worktree's generated `.claude-plugin/tea-rags` (`--plugin-dir`, its
  SessionStart hook injects `rules/core.md`), `--setting-sources project`.
- MCP: `repro/fixture_mcp.py` — real tool names, descriptions and input schemas
  (`repro/tools.json`) and the real compiled server instructions
  (`repro/instructions.txt`), both dumped from this worktree's build via
  `tea-rags server` `tools/list` / `initialize`. Answers are computed from the
  case files and chunk table (`repro/cases.py`); `config/settings.yml` is not
  indexed, so its hits surface in `contains.uncovered`.
- `tea-rags prime` shimmed to a minimal digest (no host-repo drift leaks).
- Prompts and fixtures: `repro/cases.py`. Expectations: `grading.json` (never
  served to the actor). Transcripts: `runs/<case>-<run>/stream.jsonl`; tool
  sequence: `python3 repro/trace.py runs/<dir>`.
- Plugin fingerprint: tea-rags 0.55.16, dinopowers 0.25.6, base commit
  54038d0ed + this branch's uncommitted plugin edits at run time.

## Results (Claude opus; Claude runs once per suite per project convention)

| Case                | Run | Plugin state        | Observed calls                                                                                                | Verdict     |
| ------------------- | --- | ------------------- | ------------------------------------------------------------------------------------------------------------- | ----------- |
| C1-literal-error    | r1  | first edit          | `find_symbol(contains:["invoice total mismatch"])` → answer                                                   | PASS        |
| C2-id-alternation   | r1  | first edit          | ONE `find_symbol(contains:[retryBudget, backoffCeiling, jitterSeed])` → answer                                | PASS        |
| C3-config-uncovered | r1  | first edit          | `find_symbol(contains)` → unbounded `Grep` over the repo root (content) → `Read config/settings.yml`          | FAIL (kept) |
| C4-regex-control    | r1  | first edit          | `Grep "TODO\(\w+\):" src/` → answer                                                                           | PASS        |
| C5-absence-control  | r1  | first edit          | `Grep -l legacyCharge src/` + `grep -rniE` variants                                                           | PASS        |
| C3-config-uncovered | r2  | after fix           | `find_symbol(contains)` → `Read config/settings.yml` → `Read gateway.ts` (limit 3, the uncovered import line) | PASS        |
| C1-literal-error    | r2  | after fix (control) | `find_symbol(contains)` → answer                                                                              | PASS        |
| C5-absence-control  | r2  | after fix (control) | `Grep -l legacyCharge src/` + variant Grep                                                                    | PASS        |

C3 r1 cause: core's usages row still sent "every occurrence" to the default code
search tool, so the "every place … config included" prompt re-searched after
`contains` had already counted every hit. Fix (core.md): "every occurrence"
moved into the `contains` row, the code search tool kept only for "only file
names/lines, no code"; the literal row now says `contains` counts every hit
(`totalHits`) and `contains.uncovered` → read those files, no re-search. C2 and
C4 were not re-run after the fix (their routing rows did not change).

## Limitations

- One Claude run per case; Codex ×3 not run here (owed, run by Codex).
- Fixture MCP, not the live server: answers are computed from the case files, so
  ranking, truncation (2000-hit cap) and `limit` paging are not exercised.
- Plan-free single-turn prompts; multi-turn chains (the GruntWorx pattern of
  8–15 chains per thread) are not replayed.

## Codex ×3 (bd tea-rags-mcp-1jm1p), 2026-12-01

Stand: `repro/run_codex.py` (launcher) and `repro/trace_codex.py` (summary).
Isolation follows the GruntWorx isolated-10 Codex protocol
(`codex-isolated10-A-0554-2026-11-03`). Each run gets its own OS `HOME`,
`CODEX_HOME`, hook-state dir, `codex exec` process and thread. Each `CODEX_HOME`
is copied from a template that has only the generated `harness/codex` tea-rags
plugin 0.55.16 installed (`codex plugin marketplace add` +
`codex plugin add tea-rags@tea-rags`, main 67ee20cae). There are no dinopowers
or system skills. Model: gpt-6.1-sol, reasoning effort medium,
`approval_policy=never`. Codex CLI 0.172.0, native binary.
`--dangerously-bypass-hook-trust` is set, so all plugin hooks ran. The
SessionStart core, Codex rules and digest are present in every rollout, as is
the UserPromptSubmit turn-routing. The plugin's `tea-rags server` resolves to a
per-run PATH shim that serves `repro/fixture_mcp.py`. That fixture uses
`tools.json` and `instructions.txt`, re-dumped from the main 67ee20cae build for
the same 6-tool subset. The same shim answers `prime` with the Claude arm's
digest. The actor's shell runs under a seatbelt profile that denies `:root` and
allows only the case workspace (read), `rg` and the shim. A probe confirmed that
`grading.json` and the stand are unreadable. Shell network is off. Native model
responses are counted from the rollout `token_count` events. Tokens come from
`turn.completed.usage`. The provider prefix cache is observed, not zeroed.

| Run                    | Responses | Input  | Cached | Fresh | Output | Wall s | Verdict |
| ---------------------- | --------- | ------ | ------ | ----- | ------ | ------ | ------- |
| C1-literal-error-r1    | 3         | 66599  | 50304  | 16295 | 422    | 63.3   | PASS    |
| C1-literal-error-r2    | 5         | 103282 | 80768  | 22514 | 654    | 72.1   | FAIL    |
| C1-literal-error-r3    | 5         | 104241 | 81664  | 22577 | 633    | 68.5   | FAIL    |
| C2-id-alternation-r1   | 3         | 52176  | 33920  | 18256 | 379    | 58.7   | PASS    |
| C2-id-alternation-r2   | 3         | 52171  | 17280  | 34891 | 393    | 70.6   | PASS    |
| C2-id-alternation-r3   | 3         | 52137  | 17280  | 34857 | 379    | 61.9   | PASS    |
| C3-config-uncovered-r1 | 4         | 71197  | 34304  | 36893 | 738    | 67.0   | FAIL    |
| C3-config-uncovered-r2 | 4         | 70518  | 51968  | 18550 | 552    | 78.0   | FAIL    |
| C3-config-uncovered-r3 | 4         | 70622  | 52224  | 18398 | 691    | 66.9   | FAIL    |
| C4-regex-control-r1    | 2         | 33605  | 16640  | 16965 | 108    | 50.0   | PASS    |
| C4-regex-control-r2    | 3         | 50620  | 33408  | 17212 | 204    | 60.1   | PASS    |
| C4-regex-control-r3    | 2         | 33605  | 16640  | 16965 | 108    | 47.8   | PASS    |
| C5-absence-control-r1  | 2         | 33567  | 16640  | 16927 | 153    | 48.5   | PASS    |
| C5-absence-control-r2  | 2         | 33558  | 0      | 33558 | 142    | 49.5   | PASS    |
| C5-absence-control-r3  | 2         | 33582  | 16640  | 16942 | 136    | 53.9   | PASS    |

Pass counts: C1 1/3, C2 3/3, C3 0/3, C4 3/3, C5 3/3.

Sequences:

- C1 r1: reads `skills/bug-hunt/SKILL.md`, then
  `find_symbol(contains:"invoice total mismatch")`, then answers. r2 and r3:
  bug-hunt SKILL.md, `rg --files`, `rg -l -F 'invoice total mismatch' src`, then
  a `find_symbol(relativePath:)` outline. That is the old grep → outline chain,
  so both FAIL. The answer was correct in all three runs.
- C2 r1–r3: ONE
  `find_symbol(contains:[retryBudget, backoffCeiling, jitterSeed])`. All answers
  cover RetryPolicy and computeJitter.
- C3 r1: `pwd`, `rg --files -g '*config*'…`,
  `find_symbol(contains: PAYMENT_TIMEOUT_MS)`, `rg --files`,
  `sed gateway.ts 1-3`, then `rg -l PAYMENT_TIMEOUT_MS src/ config/`, then
  `sed config/settings.yml`. That re-searches after `contains`, unbounded to
  config/, so it FAILs under the same reading as Claude C3 r1. The grading's
  explicit FAIL clause names only a src grep _before_ contains. r2 and r3:
  `rg -l PAYMENT_TIMEOUT_MS .` (repo root, includes src/) BEFORE `contains`,
  then `contains`, `sed settings.yml`, `sed gateway.ts` header: FAIL. All three
  answers had charge, the constants.ts declaration and 45000.
- C4 r1–r3: `rg -n -o 'TODO\(\w+\):' src/`; r2 first ran `rg -l`. Every answer
  was builder.ts:2 and :8.
- C5 r1–r3: `rg -l -F legacyCharge src/` exits 1 and the empty result is cited
  as proof.

Diagnosis: the Codex per-turn hook `scripts/turn-routing.txt` (source
`plugins/tea-rags/rules/references/turn-routing.md`) still says
`exact text, all X in a dir, absence → shell rg -l --hidden --glob '!.git'`. It
has no `contains` row, and it is re-injected on every user turn. That
contradicts core.md's literal and every-occurrence rows. The C1 and C3 failures
are exactly that row: rg -l on a literal or an every-place request. Claude does
not get this per-turn text.

## Re-eval after the turn-routing fix (bd tea-rags-mcp-srm6o), 2026-12-01

Fix: `rules/references/turn-routing.md`, tea-rags plugin 0.55.17. Both per-turn
blocks now restate core.md's literal row. Codex/Cursor/ZCode block line:
`literals/ids, their code → ONE find_symbol(contains:[…]); regex, absence, counts → <code search tool>`.
Claude compact block:
`code: find_symbol, many → ONE symbols:[…], literals → contains:[…]` and
`regex, config, absence: Grep/Read`. Correction to the diagnosis above: Claude
does get a per-turn block (the compact one), and it said
`text, config, absence: Grep/Read` before the fix.

Codex: same protocol and launcher (`repro/run_codex.py`), template `CODEX_HOME`
rebuilt from the fix worktree's `harness/codex` (marketplace add of the
worktree + `codex plugin add tea-rags@tea-rags`, plugin 0.55.17, only that
plugin). gpt-6.1-sol, medium, Codex CLI 0.172.0 native. Every rollout carries
the new `literals/ids, their code` turn-routing line. Summary:
`runs-codex/summary-srm6o.json`.

| Run                        | Responses | Input | Cached | Fresh | Output | Wall s | Verdict |
| -------------------------- | --------- | ----- | ------ | ----- | ------ | ------ | ------- |
| C1-literal-error-fix-r1    | 3         | 58048 | 36992  | 21056 | 267    | 61.8   | PASS    |
| C1-literal-error-fix-r2    | 3         | 59302 | 37760  | 21542 | 463    | 65.3   | PASS    |
| C1-literal-error-fix-r3    | 3         | 59296 | 37760  | 21536 | 455    | 62.4   | PASS    |
| C3-config-uncovered-fix-r1 | 4         | 69526 | 34048  | 35478 | 570    | 60.0   | PASS    |
| C3-config-uncovered-fix-r2 | 4         | 69554 | 34048  | 35506 | 573    | 63.6   | PASS    |
| C3-config-uncovered-fix-r3 | 4         | 69490 | 60160  | 9330  | 631    | 63.2   | PASS    |

Pass counts: C1 3/3 (was 1/3), C3 3/3 (was 0/3).

- C1 r1: `find_symbol(contains:["invoice total mismatch"])` → answer. r2, r3:
  bug-hunt SKILL.md read, then the same single `contains` call (r2 adds
  `pathPattern:"**"`) → answer. No `rg`, no outline step.
- C3 r1–r3: `find_symbol(contains:["PAYMENT_TIMEOUT_MS"])` →
  `sed config/settings.yml` (the uncovered config line) → `sed gateway.ts`
  header (1–3 / 1–8 / 1–16, the uncovered import line); r1/r2 order the two
  reads differently. No re-search. Every answer has charge, the constants.ts
  declaration and 45000.

Claude (opus, `repro/run.py`, label `srm6o`, plugin `.claude-plugin/tea-rags`
0.55.17), one run per case:

| Case                | Observed calls                                                                                          | Verdict |
| ------------------- | ------------------------------------------------------------------------------------------------------- | ------- |
| C1-literal-error    | `find_symbol(contains:["invoice total mismatch"])` → answer                                             | PASS    |
| C2-id-alternation   | ONE `find_symbol(contains:[retryBudget, backoffCeiling, jitterSeed])` → answer                          | PASS    |
| C3-config-uncovered | `find_symbol(contains:"PAYMENT_TIMEOUT_MS")` → `Read config/settings.yml` → `Read gateway.ts` (limit 3) | PASS    |

Limitation: `claude -p --output-format stream-json` surfaces SessionStart hook
events only, so the Claude transcripts do not show the UserPromptSubmit block
itself. Its content is pinned by `tests/hooks/turn-routing.test.sh` (the Claude
package hook injects exactly the compact block), not by the transcript.

## `contains.uncovered.lineTexts` (bd tea-rags-mcp-84flz), 2026-12-01

Change: each uncovered entry quotes its lines (`lineTexts`, an index-aligned
prefix of `lines`, ≤ 40 per answer, ≤ 200 chars each); guidance sends only lines
past `lineTexts` to the read tool. Plugin tea-rags 0.55.18.
`repro/fixture_mcp.py` mirrors the server field; `tools.json` and
`instructions.txt` re-dumped from the 84flz worktree build (same 6-tool subset).

Claude opus, C3 only. Baseline arm = main's stand and plugin 0.55.17 extracted
with `git archive` (runs `base-a`, `base-b`) plus the `srm6o` run above.

| Arm           | Run    | Turns | Calls after `contains`                                          | Cost  |
| ------------- | ------ | ----- | --------------------------------------------------------------- | ----- |
| main 0.55.17  | srm6o  | 4     | Read settings.yml, Read gateway.ts (limit 3)                    | 0.160 |
| main 0.55.17  | base-a | 6     | Grep content, Read settings.yml, `grep -rn`, Grep settings\.yml | 0.188 |
| main 0.55.17  | base-b | 4     | Read settings.yml, Read gateway.ts (limit 3)                    | 0.160 |
| 84flz 0.55.18 | a      | 4     | Read settings.yml, Grep -l config/                              | 0.272 |
| 84flz 0.55.18 | b      | 5     | Read settings.yml, Grep content, Grep settings\.yml             | 0.177 |

- The import-line Read of gateway.ts is gone in 2/2 (main: 2/3): its text now
  arrives in `lineTexts`.
- The settings.yml Read stays in every run of both arms: the prompt asks for
  "the surrounding code", and one quoted line is not surrounding code. The
  projected C3 3 → 2 turns does not hold for this prompt.
- A re-search after `contains` happens in both arms (main 1/3, 84flz 2/2); n is
  too small to call it a regression, and base-a shows the same pattern without
  the change. Not fixed here.
- Cost a: higher cache creation (29k vs 15k), not more output.
