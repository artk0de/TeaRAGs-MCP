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
