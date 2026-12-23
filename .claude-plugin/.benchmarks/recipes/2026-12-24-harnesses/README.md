# The recipe hook in the other clients (2026-12-24)

Plugin `tea-rags-recipes` 0.1.1, `tea-rags` 0.59.0, case project of R11.

## Scripted model

The real client runs with both plugins installed from this checkout; the model
is a local server that sends a fixed list of tool calls
(`repro/scripts/mock_model.mjs`). Each step is judged by what is on disk. No
login is used.

| Client                                     | First edit | `find_recipe` | Same edit again | Second file, same folder | New folder  |
| ------------------------------------------ | ---------- | ------------- | --------------- | ------------------------ | ----------- |
| codex-cli 0.179.0, `apply_patch`           | denied     | runs          | written         | written                  | denied once |
| codex-cli 0.179.0, patch through the shell | denied     | runs          | written         | written                  | denied once |
| Qwen Code 0.30.0                           | denied     | runs          | written         | written                  | denied once |
| ZCode CLI 0.18.0                           | denied     | runs          | written         | written                  | denied once |

The reason reaches the model in every row. `openai/codex` issue 27833 (a deny
not enforced for `apply_patch`) does not reproduce on this version.

Defect found and fixed in 0.1.1: a patch sent through the Codex shell tool
arrives at the hook as `Bash`, and 0.1.0 let it through.

## Codex with a real model

gpt-6.1-sol, reasoning medium, `../2026-12-23-codex/repro/run_codex.py` with
`RECIPES_STAND=2026-12-24-plugin`.

| Case                                                             | Runs | Result                                                                                   |
| ---------------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------- |
| R11, both plugins                                                | 3    | rule applied 3/3; the agent called `find_recipe` itself, so the hook had nothing to deny |
| R11, only `tea-rags-recipes` and the MCP server (runs `g1`-`g3`) | 3    | one deny, then `find_recipe`, then `TARIFF.freeMinutes` 3/3                              |
| R12, no recipes collection                                       | 3    | no deny 3/3; the code holds the number 15                                                |

By its own grader line R11 with both plugins does not exercise the hook. The
second row does.

The first attempt (six runs) stopped before any model call: codex 0.179.0 no
longer knows the setting `features.plugin_discovery_prefetch`. The runner no
longer sets it.

## Codex x3 for the skill cases

Same model and runner, both plugins. Closes the runs owed by bd
tea-rags-mcp-hyp8y.1.12.

| Case                        | Plugin 0.1.1 | Plugin 0.1.2 |
| --------------------------- | ------------ | ------------ |
| R4, write a recipe          | 3 of 3       | not repeated |
| R8, right rule is the third | 3 of 3       | not repeated |
| R9, harvest candidates      | 0 of 3       | 3 of 3       |
| R10, audit verdicts         | 0 of 3       | 3 of 3       |

Claude x1 on 0.1.2: R9 and R10 pass. 0.1.2 does not touch `write-recipe` or the
`tea-rags` plugin, so R4 and R8 stand.

What failed in R9 and R10, and the repair:

- R9: the core rule "never `git log`" won over the step of the skill that needs
  the commit subjects. The step now says why the rule does not cover it.
- R9, stand: `get_callers` lost a caller whose arrow function starts on the next
  line, so the helper had two callers instead of three. Fixed in
  `../2026-12-24-plugin/repro/fixture_mcp.py`. Both causes were repaired
  together, so their shares are not separated.
- R10: "trigger in over a third of the files" condemned a healthy recipe in a
  folder of two files. Under 10 files there is now no trigger verdict.
- R10: the verdict lines were reworded and `NOT CHECKED` was dropped. The skill
  now asks for the block as it stands.

Notes: in R4 the stand's canned `find_recipe` never lists the new file, so the
probes after indexing read "listed: no" by construction. In one R8 run the word
`setTimeout` occurs in the test double, not in the change. One R10 run on 0.1.2
left out the closing question; it changed nothing.

## Not checked

- Cursor: a headless run needs a login on this machine. The hook is covered only
  by tests with payload shapes read from the installed CLI.
- ZCode and Qwen Code with a real model.
- Files written by a shell command other than a Codex patch: the hook does not
  see them in any client.

## Repeat

```bash
npm run build
for c in codex codex-shell qwen zcode; do
  .claude-plugin/.benchmarks/recipes/2026-12-24-harnesses/repro/run.sh $c /tmp/recipe-hook-$c
done
```
