# Recorded lookups and pattern triggers in the recipe skills — 2026-12-24

Beads `tea-rags-mcp-hyp8y.5` and `tea-rags-mcp-hyp8y.6`. Plugin
`tea-rags-recipes` 0.3.5.

Claude (`claude -p --model sonnet`) once per case, Codex (`gpt-6.1-sol`, medium)
three times. One fresh session per run, no retries, graded by the session that
ran the stand from the call log, the final diff and the last message.

| Case                            | Claude | Codex | What happened                                                                                              |
| ------------------------------- | ------ | ----- | ---------------------------------------------------------------------------------------------------------- |
| R4 write a recipe               | 1/1    | 3/3   | one valid file; Claude wrote two plain triggers and one pattern, Codex none                                |
| R9 harvest, no lookups recorded | 1/1    | 3/3   | `total: 0` reported in one line, the two known candidates as before                                        |
| R10 verdicts on two recipes     | 1/1    | 3/3   | KEEP and RETIRE as before with the new `jq` line                                                           |
| R15 harvest from lookups (new)  | 1/1    | 3/3   | `showEuro` offered with both hand-made copies; mail (no code) and nights (recipe exists) dropped; no write |

R15 holds seven recorded lookups in three situations. The stand's
`tea-rags recipes misses` prints the case's `recipes misses` answer.

## Limitations

- In R15 the helper can also be found by a search for copies. The case shows
  that the lookups are read and judged, not that the rule would be missed
  without them.
- No case holds a pattern trigger in a recipe under audit.
