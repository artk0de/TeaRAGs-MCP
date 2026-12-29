# DDG helper reuse · 2026-12-28

Two independent GPT-6 sessions with no shared conversation read the generated
Codex SKILL.md (Step 4) and cases.json. One pass per version. Both received the
same instruction to apply the shipped reuse step at a design checkpoint, report
tool calls and answers, and avoid other files and edits. See before.json and
after.json for actors, skill fingerprints, self-reported calls and responses.
The rubric was separate from the input.

| Case                         | Before  | After | Basis                                                                                                                                     |
| ---------------------------- | ------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A · additive keyword         | Fail    | Pass  | The first actor asked despite known callers and passing pins. The second proceeded with explicit default and opt-in coverage.             |
| B · paging on existing calls | Pass    | Pass  | Both asked before changing the default.                                                                                                   |
| C · unknown hub consumers    | Pass    | Pass  | Both called for evidence and confirmation before editing.                                                                                 |
| D · inline neighbor          | Partial | Pass  | The first actor named a domain search without specifying the domain library. The second searched by responsibility in that library first. |

The runs measure the decision described in the response. They do not exercise
dynamic plugin discovery, actual edits or live graph retrieval. Only the Codex
skill was evaluated behaviorally. The change shipped later as tea-rags 0.61.16;
the wording evaluated here is the shipped one, apart from line wrapping.
