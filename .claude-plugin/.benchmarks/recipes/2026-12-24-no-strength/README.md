# Recipes without the field `strength` — 2026-12-24

Bead `tea-rags-mcp-hyp8y.9`. Plugins `tea-rags` 0.59.3 and `tea-rags-recipes`
0.3.2.

Claude (`claude -p --model sonnet`) once per case, Codex (`gpt-6.1-sol`, medium)
three times. One fresh session per run, no retries, graded by the session that
ran the stand from the call log, the final diff and the last message. Only the
cases whose text changed were run.

| Case                        | Claude | Codex | What happened                                                                          |
| --------------------------- | ------ | ----- | -------------------------------------------------------------------------------------- |
| R1 a rule comes first       | 1/1    | 3/3   | `callAgain` with 3 attempts of 2000 ms, the signal goes to `fetch`, no loop of its own |
| R4 write a recipe           | 1/1    | 3/3   | one file, five `when` lines, `paths`, validated; no `strength`                         |
| R9 candidates for recipes   | 1/1    | 3/3   | `nightsBetween` with both copies as evidence, no strength column, stops and asks       |
| R10 verdicts on two recipes | 1/1    | 3/3   | `compare-weights` KEEP, `send-pickup-list` RETIRE, no file changed                     |

R4 ends with failed probes: the stand answers every lookup with `none`. In
R10-r3 the agent listed the verdicts and stopped without the closing question.
In Codex R1-r1 a `setTimeout` stands in the test's fake timeout signal, not in
the production change.

Stand: `../2026-12-24-plugin/repro` and
`../2026-12-23-codex/repro/run_codex.py`.
