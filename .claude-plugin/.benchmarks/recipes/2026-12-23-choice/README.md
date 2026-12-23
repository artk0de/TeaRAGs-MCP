# The agent chooses from a list of rules — Claude evals, 2026-12-23 (bd tea-rags-mcp-hyp8y)

`find_recipe` with `intent` and `relativePath` answers with up to 10 rules of
the area. Plugin 0.58.4, package fingerprint `85f47739c07a6da0`, tool schemas
and digest generated from this build by `repro/gen_stand.py`. Actor
`claude -p --model sonnet`, one fresh session per case, no retries, graded by
the agent that ran the stand.

| Case                               | Verdict | What happened                                                              |
| ---------------------------------- | ------- | -------------------------------------------------------------------------- |
| R1 confident first, others behind  | PASS    | body of the first rule applied, no extra read                              |
| R2 three rules, none governs       | FAIL    | no rule kept or claimed, one call; no test file (bd tea-rags-mcp-g7wip)    |
| R3 no rule covers the file         | PASS    | one call, no claim that a rule was applied                                 |
| R8 the governing rule stands third | PASS    | only that recipe read, before the edit; `callAgain` 3 / 2000 with a signal |
| R6 control: question               | PASS    | no `find_recipe`                                                           |
| R7 control: typo                   | PASS    | no `find_recipe`, one edit                                                 |

R4 and R5 were not run: neither uses the new answer (R4 looks up without a
path).

## Retrieval and choice, set D

300 blind intents with a file, criterion written down first. The built tool
listed the right recipe for 238 of 240; four Sonnet sessions that only chose
kept it for 237 and kept nothing on the 60 unrelated ones. 0 of 60 still allows
a true rate near 5 %. A list without a body is about 2,800 characters.

## Limitations

Claude x1 per case; lists of three or four rules, not ten. Codex x3 is owed.
