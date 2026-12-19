# Per-Turn Routing Re-Inject

**Owner:** `scripts/turn-routing.sh`, run on every user prompt (Claude Code and
Codex `UserPromptSubmit`; Cursor `beforeSubmitPrompt` arms the turn and its
first `postToolUse` delivers). Benchmarks showed tea-rags use collapsing after
~14 questions of one session while the SessionStart core stayed in context: a
short restatement at each turn keeps the routing current.

Single source: the generators render the block below, in harness dialect, into
each non-Claude package's `scripts/turn-routing.txt` (e.g.
`harness/codex/tea-rags/scripts/turn-routing.txt`); Claude Code reads it from
this file. Keep it ≤ 400 bytes — the test `tests/hooks/turn-routing.test.sh`
pins it — and keep it a restatement of `rules/core.md` routing, never a new
rule.

## The block to inject

```
tea-rags routing (this turn):
- code via find_symbol; config/specs/stubs → default code read tool
- concepts → semantic_search
- how X works / callers → get_callees / get_callers; A→B path → find_symbol ids → trace_path
- literals/ids → ONE find_symbol(contains:[…]); regex, absence, counts → default code search tool
- many ids/files at once: ONE find_symbol(symbols:[…])
```

## The compact block (Claude)

Claude Code (`turn-routing.sh --harness claude`, which reads this file directly)
injects this block instead of the one above; Codex and Cursor keep theirs. It
names the same six routes in ≤ 185 characters (160 until 2026-12-01, when the
literal route `find_symbol(contains:)` joined, bd tea-rags-mcp-srm6o). Its gate
is the next 39-question Claude A/B: if the late-thread tea-rags share drops,
revert to the block above.

```
tea-rags each turn:
- code: find_symbol, many → ONE symbols:[…], literals → contains:[…]
- concepts: semantic_search; flow: get_callees/get_callers
- regex, config, absence: Grep/Read
```
