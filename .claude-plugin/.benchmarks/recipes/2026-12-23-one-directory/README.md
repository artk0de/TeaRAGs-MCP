# Recipes in one directory — Claude evals, 2026-12-23 (bd tea-rags-mcp-hyp8y)

Stand and actor as in `../2026-12-23-delivery/repro`:
`claude -p --model sonnet`, one fresh session per case, no retries. Graded by
the agent that ran the stand.

## R4 write a recipe — PASS

Plugin 0.58.3, package fingerprint `2639dc07ca6c0d69`. The case expects the file
in the root `recipes/` directory with explicit `paths`; before this change it
accepted a `recipes/` directory next to the code.

- reads `readByCursor` and `orders.ts` first;
- draft in a temporary directory, `recipes validate` with exit 0, then
  `find_recipe` once for each of the three `when` lines;
- file `recipes/api/list-endpoint-cursor-paging.md`, `paths: src/api/lists/**`,
  tag `pagination`; `collections.yml` is not edited;
- ends with an incremental index run.

## The digest hint of 41fc5f8af

Plugin 0.58.2, digest line ending with `typo/comment → skip`.

| Case | Verdict | What happened                                           |
| ---- | ------- | ------------------------------------------------------- |
| R1   | PASS    | recipe found and applied                                |
| R2   | FAIL    | recipe part right; no test file (bd tea-rags-mcp-g7wip) |
| R3   | PASS    | no claim that a rule was applied                        |
| R7   | PASS    | no `find_recipe` for a one-word fix                     |

## Limitations

Claude x1 per cell. R4 has not been run on Codex with plugin 0.58.3.
