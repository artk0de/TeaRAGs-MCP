# tea-rags-recipes

A recipe is one short markdown file in `recipes/` that states a project rule for
one situation. This plugin helps you find, write and check recipes, and makes
the agent look them up before it edits code.

## What it holds

| Part                               | What it does                                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `tea-rags-recipes:harvest-recipes` | Finds rules worth recording. Shows at most 10 candidates with evidence, asks which to write           |
| `tea-rags-recipes:write-recipe`    | Writes or revises one recipe per pass, with format check, overlap check and indexing                  |
| `tea-rags-recipes:audit-recipes`   | Gives every recipe a verdict, `KEEP`, `FIX`, `MERGE` or `RETIRE`. Removes a file only after you agree |
| `scripts/recipe-gate.mjs`          | Hook. Denies the first edit in a folder when the agent has not called `find_recipe` for it            |

`find_recipe` belongs to the TeaRAGs MCP server and works without this plugin.

## The hook

Before a file edit it checks whether this agent has called `find_recipe` for the
folder of that file. If not, the edit is denied once, with the call to make in
the reason. The agent makes the call, keeps the one rule that applies or none,
and repeats the edit.

- One deny per folder and agent. The repeated edit passes even without a call.
- A recipe may hold only for new files or only for existing ones (`mode`). When
  a lookup left out rules of the other kind, the folder can be denied once more:
  the agent looked up the rules for a new file and then changes an existing one,
  or the other way round. A file the agent created itself stays a new file.
- A call with `relativePath` covers its folder and everything below it. A call
  without `relativePath` covers nothing.
- Silent in a project whose `.tea-rags/collections.yml` declares no collection
  of type `recipes`.
- Never for `.md`, `.mdx` and `.txt` files, for files under `recipes/`, `.git`
  or `node_modules`, or for files outside the project.
- Any error inside the hook lets the edit through.

The hook has been checked in Claude Code, Codex, ZCode and Qwen Code. In Cursor
it has not been seen running in a live session yet.

It watches the edit tools of the client. A file written by a shell command
(`cat > file`, `sed -i`) passes, except a patch that Codex sends through the
shell.

To turn the hook off, disable the plugin. It has no other switch.

## Install

The plugin needs `tea-rags` and lives in the same marketplace.

| Client      | Command                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| Claude Code | `/plugin install tea-rags-recipes@tea-rags`                                                              |
| Codex CLI   | `codex plugin add tea-rags-recipes@tea-rags`, then trust the hook in `/hooks`                            |
| Cursor      | `cp -R <path to the clone>/harness/cursor/tea-rags-recipes ~/.cursor/plugins/local/`, then Reload Window |
| ZCode       | `zcode plugins install tea-rags-recipes@tea-rags`                                                        |
| Qwen Code   | `qwen extensions link "$(npm root -g)/tea-rags/harness/qwen/tea-rags-recipes"`                           |

The file format and the tool are described on the
[recipes page](https://artk0de.github.io/TeaRAGs-MCP/usage/advanced/recipes).
