# tea-rags-recipes

A recipe is one short markdown file in `recipes/` that states a project rule for
one situation. This plugin helps you find, write and check recipes, makes the
agent look them up before it edits code, and shows it the rules its change looks
like breaking.

## What it holds

| Part                               | What it does                                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `tea-rags-recipes:harvest-recipes` | Finds rules worth recording. Shows at most 10 candidates with evidence, asks which to write           |
| `tea-rags-recipes:write-recipe`    | Writes or revises one recipe per pass: format, overlap, eval cases with and without it, index         |
| `tea-rags-recipes:audit-recipes`   | Gives every recipe a verdict, `KEEP`, `FIX`, `MERGE` or `RETIRE`. Removes a file only after you agree |
| `scripts/recipe-gate.mjs`          | Hook. Denies the first edit in a folder when the agent has not called `find_recipe` for it            |
| `scripts/recipe-check.mjs`         | Hook. At the end of a turn sends the agent back once when its edits look like breaking a recipe       |

`find_recipe` belongs to the TeaRAGs MCP server and works without this plugin.

`harvest-recipes` reads the project's instructions, its fix history, copies of
shared helpers, review remarks you give it, and the lookups that found no sure
rule. The server keeps those lookups on your machine;
`tea-rags recipes misses --project <alias>` prints them.

## Before an edit

Before a file edit it checks whether this agent has called `find_recipe` for the
folder of that file. If not, the edit is denied once, with the call to make in
the reason. The agent makes the call, keeps every rule that applies or none, and
repeats the edit.

- One deny per folder and agent. The repeated edit passes even without a call.
- A recipe may hold only for new files or only for existing ones (`mode`). When
  a lookup left out rules of the other kind, the folder can be denied once more:
  the agent looked up the rules for a new file and then changes an existing one,
  or the other way round. A file the agent created itself stays a new file.
- A call with `relativePath` covers the files of its folder. A folder below it
  needs a call of its own, because the answer is ranked by what the agent says
  it changes there. A call without `relativePath` covers nothing.
- When the conversation is compacted or cleared, the rules read before are gone
  from it, so each folder is asked about once more.
- Silent in a project whose `.tea-rags/collections.yml` declares no collection
  of type `recipes`.
- Never for `.md`, `.mdx` and `.txt` files, for files under `recipes/`, `.git`
  or `node_modules`, or for files outside the project.
- Any error inside the hook lets the edit through.

It watches the edit tools of the client. A file written by a shell command
(`cat > file`, `sed -i`) passes, except a patch that Codex sends through the
shell.

## At the end of a turn

A recipe may carry `triggers`, code that suggests its situation, and `check`,
code that proves the rule was followed. When the agent is about to finish, the
hook asks `review_changes` for its section `recipeTriggers` over the uncommitted
change. A trigger on an added line with the `check` missing from that file sends
the agent back once, with the file, the line and the rule. The agent follows the
rule or says why it does not apply here.

- Only files the agent itself edited count, and each recipe is shown once per
  file.
- No call is made for a turn without edits, or when the agent has already read
  the section in a `review_changes` of its own.
- Recipes without `check` never send the agent back. Most rules have none: they
  cannot be told from a line of code.
- Work committed before the turn ends is not looked at.
- The call takes a second or two. Without a `tea-rags` binary, or when the call
  fails, the turn ends as usual.

## On review

A recipe may also say when a reviewer must check it, in `when_on_review`:
circumstances the diff itself shows, such as "the diff adds a table with a file
path column". `review_changes` lists the recipes to check in its section
`recipeReview`, and `find_recipe` with `mode: "review"` does the same for a list
of files. No hook uses this field. A recipe with `when_on_review` and no `when`
is for review only and is not offered before an edit.

## Clients

Both hooks have been checked in Codex, ZCode and Qwen Code, the first one in
Claude Code too. In Cursor neither has been seen running in a live session yet.
ZCode has no event for the end of a subagent, so there only the main agent is
checked at the end.

To turn the hooks off, disable the plugin. It has no other switch.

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
