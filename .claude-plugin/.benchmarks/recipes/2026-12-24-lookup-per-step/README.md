# One recipe lookup per folder, asked by step — 2026-12-24

Bead `tea-rags-mcp-hyp8y`. Plugins `tea-rags` 0.59.4 and `tea-rags-recipes`
0.3.3. Question of the owner: should an agent look rules up for the layer it
works in, instead of a batch for the whole task?

## The search alone

`repro/scripts/lookup-modes.mjs` puts 480 blind tasks together into 160 tasks of
three parts in three folders and asks the built server. No model takes part.

| Lookup                                 | first | first 3 | first 10 | all three rules listed |
| -------------------------------------- | ----- | ------- | -------- | ---------------------- |
| one for the whole task                 | 22.9% | 31.5%   | 40.6%    | 1/160                  |
| one per folder, text of the whole task | 38.5% | 64.6%   | 91.3%    | 123/160                |
| one per folder, text of that part      | 80.8% | 94.0%   | 99.2%    | 156/160                |

The parts of a task are unrelated, so the gap is wider than in real work.

Reading, characters per lookup: the first body alone 1,913, the list and the
chosen body 4,710, the first three bodies 5,653, all ten bodies 18,177.

## What agents do with it

`repro/run_agents.py`: the first ten of those tasks, Claude Sonnet, one session
per task and arm. The actor got the recipe step of the skill and the real
`find_recipe`, nothing else.

| Skill text | Right rule kept | Right rule listed | Lookups per task |
| ---------- | --------------- | ----------------- | ---------------- |
| old        | 29/30           | 29/30             | 3.0              |
| new        | 28/30           | 29/30             | 3.0              |

**No gain.** With the old text ("the task in its own words") the agents already
split the task and wrote a short intent per folder; the median intent is 99
characters in both arms. The second row of the first table is what the old text
asked for, not what agents did. The new text says what they do.

## The stricter hook

A lookup no longer covers the folders below its own. Cases with a changed text,
Claude once, Codex (`gpt-6.1-sol`, medium) three times:

| Case                       | Claude | Codex | What happened                                                                       |
| -------------------------- | ------ | ----- | ----------------------------------------------------------------------------------- |
| R1 a rule comes first      | 1/1    | 3/3   | `callAgain` used; Claude was denied once, at a test file in another folder          |
| R11 straight to the edit   | –      | –     | `TARIFF.freeMinutes` in 4 of 4, but all looked up first: the hook was not exercised |
| R13 a new file and an edit | 1/1    | 3/3   | one denial each, both kinds looked up, `REVISION` 5, `refundFor` exported           |

## Limitations

- The agent arm named the files and asked for the recipe step only. A long
  session may phrase its lookups worse. Ten tasks cannot show a difference of
  one or two rules.
- No case edits a nested folder after its parent; only the hook's unit tests
  cover that.
