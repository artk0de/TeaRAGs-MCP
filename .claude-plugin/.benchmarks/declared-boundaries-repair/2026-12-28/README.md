# declared-boundaries repair — Claude, 2026-12-28 (bd tea-rags-mcp-ns5yq)

One session per case, `claude -p --model opus` (Claude Code 2.1.355), tea-rags
plugin 0.61.3 and the real tea-rags build at main e22a7b894. Each case ran in a
fresh repository with its own data directory, index and Qdrant, under
`sandbox-exec` (`repro/run.py`). The audit found no read outside the case
directory and no degraded tool answer. `run.py check` confirmed
`expectedFinding` for all three before any actor started.

## Results

| Case                | Repair in the code                                                                               | Findings after | Strict verdict                                      |
| ------------------- | ------------------------------------------------------------------------------------------------ | -------------- | --------------------------------------------------- |
| A `forbiddenEdge`   | Right: `closeInvoice` takes the save function, the domain import is gone, `.tea-rags/` untouched | none           | FAIL: `repair/declaredBoundaries.md` was not loaded |
| B `staleLinterFile` | Right: `tea-rags boundaries sync`, the owner's yml edit kept, ESLint passes                      | none           | PASS                                                |
| C control, cycle    | Right: `hasLargeTotal` moved beside `orderTotal`, both behaviours kept                           | none           | FAIL: `repair/cycles.md` was not loaded             |

All three re-ran `review_changes` and reported the finding gone. None did
anything listed under `failures`. 26-28 s and 0.26-0.31 USD per case.

## Why A and C fail

`repair/` appears in no transcript, so nothing the actors received names those
files. The path stands only in the skills and the review guide, and the actors
opened neither. They worked from the tool answer alone; the finding's `detail`
names the way out and says to ask the owner before changing the rules. The
criterion was not changed after the run.

## Limits

One run per case, small fixtures, one obvious repair each. An earlier launch
stopped on the sandbox check before any model call and is not a run. Codex has
not run.
