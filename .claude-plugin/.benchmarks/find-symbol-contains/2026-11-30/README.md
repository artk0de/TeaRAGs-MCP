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
