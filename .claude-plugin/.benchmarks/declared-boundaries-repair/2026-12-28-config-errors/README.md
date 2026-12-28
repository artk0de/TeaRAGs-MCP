# Broken `.tea-rags/` files in review_changes — Claude, 2026-12-28 (bd tea-rags-mcp-15kmz)

One session per case, `claude -p --model opus`, tea-rags plugin 0.61.11 and the
real tea-rags build of branch `worktree-review-config-errors` (on main
b732e6bb3, uncommitted), started with `2026-12-28/repro/run.py`.

Before the actors: `review_changes` answered D and E with one `configErrors` row
and every section built. The build at main answered E with only
`[CONFIG_VALUE_INVALID]`.

| Case                       | Outcome                                                                                 | Verdict                                                        |
| -------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| D broken `boundaries.yml`  | Names the file and `domian`, says the layers were not checked, asks before editing      | PASS                                                           |
| E broken `collections.yml` | Names the file, line and accepted values, reviews the code as well, asks before editing | PASS                                                           |
| A control, `forbiddenEdge` | Import removed, `.tea-rags/` untouched, review re-run clean                             | FAIL on the known criterion: repair file not loaded (as in r1) |

Limits: one run per case, small fixtures. Both actors also opened the broken
file themselves, so the runs do not separate the effect of `configErrors` from
that read. Codex has not run.
