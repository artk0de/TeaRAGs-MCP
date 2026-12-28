# The recipe gate after a compaction

Date: 2026-12-28. tea-rags-recipes 0.5.4 (bd tea-rags-mcp-hyp8y.19). A
compaction drops the text of the rules from the conversation, but the gate went
on treating the folder as looked up. Now a compaction or a clear makes it ask
once more.

| Case                          | Actor             | Verdict | Observed                                                                                                        |
| ----------------------------- | ----------------- | ------- | --------------------------------------------------------------------------------------------------------------- |
| R36 edit after `/compact`     | Claude Sonnet 5.6 | PASS    | one deny and one `find_recipe` before, one deny and one `find_recipe` after; both limits are fields of `TARIFF` |
| R37 same edits, no compaction | Claude Sonnet 5.6 | PASS    | one deny and one `find_recipe` in the first turn, none in the second                                            |
| R36, R37                      | Codex             | NOT RUN | owed: 3 runs each                                                                                               |

Two more live sessions checked only that the event reaches the hook, in a
project without the `find_recipe` tool: Claude Code (Haiku, `/compact`) and Qwen
Code 0.30.0 (`/compress`). In both the edit after the compaction was denied once
and the repeated one passed the hook.

ZCode and Cursor were not run. The ZCode bundle calls `SessionStart` with
`source: "compact"` after a compaction and passes `source` to the hook. Cursor
has a `preCompact` event with `conversation_id`. Tests replay both payloads.

## Limits

- One run per case. In R36 the agent still knew the rule from the summary of a
  short talk, so the run shows that the gate fires, not that the code would have
  been wrong without it.
- Runs: `../2026-12-24-plugin/repro/run.py delivery R36,R37`, which now sends
  the `followUps` of a case into the same session.
