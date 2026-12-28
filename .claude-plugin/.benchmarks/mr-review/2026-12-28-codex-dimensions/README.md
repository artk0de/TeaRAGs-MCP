# mr-review, all scan dimensions on Codex, 2026-12-28

Does Codex make the call of every scan dimension, or does it stop early and
report a partial review? bd tea-rags-mcp-7tck6. codex-cli 0.179.0,
`gpt-6.1-sol`, reasoning medium, one isolated `codex exec` per diff and run. The
ten diffs, keys and stand are those of `../../recipes/2026-12-28-codex-review`.

## Result

| Three runs of ten diffs each          | Before, 0.61.12 | After, 0.61.13 |
| ------------------------------------- | --------------- | -------------- |
| Every dimension called                | 9 of 30         | 30 of 30       |
| callers / similar code                | 14 / 13         | 30 / 30        |
| documents / cycles                    | 11 / 12         | 30 / 30        |
| Report leaves a dimension open        | 25 of 30        | 0 of 30        |
| Needed recipe opened                  | 28 of 30        | 30 of 30       |
| Seeded violation found                | 23 of 24        | 24 of 24       |
| Other valid comments / false comments | 2 / 1           | 8 / 1          |
| Median time, fresh input tokens       | 169 s, 56 400   | 237 s, 65 900  |

`opus` graded the reports without the round, the `### Checks` block and the
sentences about review limits. The false comment is the same one in both arms
(case 05, a version bump that was already made).

- Control, graph tools removed from the tool list (cases 06, 08, 09): 3 of 3
  write "cycles: not assessed", find callers by name and make the other calls.
- Claude `sonnet` with the new text (cases 01, 03, 05, 09): 4 of 4 make every
  call and fill the block. There is no Claude run of the old text here.

## What changed in the skill

Codex had read the playbook and skipped it. The flow scheme now names the scan
calls, the scan prints a `SCANNED` count, rule 10 allows three reasons for "not
assessed", and the report has a copied `### Checks` block. The Phase Order list
repeated the flow and was removed: the block has to stay in the first 240 lines.
First wording, no tuning on these diffs.

## Limits

- The script counts calls, not how well an answer was used. Most Codex reports
  made one document search where the playbook allows up to five.
- The call graph of the changed files was still building in most cells: the
  stand starts a new process per call, so it never finishes. The reports say so.
- `gpt-6.1-sol` varies: the old text made every call in 6, 2 and 1 of 10.
- No response id occurs twice. This cannot prove that the service never reused
  an answer.
- One report (`M08-k2`) says a recipe was "not fully verified"; it is not
  counted as an open dimension.

## Stand

`repro/dimensions.py` counts the calls in the output of `trace_codex.py`,
`repro/judge_blind.py` grades. Runner, bridge and Claude arm:
`../../recipes/2026-12-28-codex-review/repro`. The control used a server
description without the graph tools. `reviews.json` holds calls and reports;
JSON, because the index skips it and the next round must not find them.
