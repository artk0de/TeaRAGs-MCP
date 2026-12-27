---
when:
  - change the text of a skill, a rule or a hook script of a plugin
  - an edit to a skill disappears after the next build or release
  - ship new guidance to the agents that use the plugin
  - add, rename or remove a skill, a rule or a hook of a plugin
  - users with auto-update never receive the corrected rule file
when_on_review:
  - the diff adds, changes or removes a file under plugins/
  - the diff changes a file under harness/, .agents/ or .cursor-plugin/
  - the diff changes .claude-plugin/<name>/ or src/mcp/resources/generated/
what:
  Edit under plugins/<name>/ and raise the version in its
  .claude-plugin/plugin.json in the same commit, never edit a generated package
tags: [plugin, versioning]
paths:
  - "plugins/**"
  - "harness/**"
  - ".claude-plugin/**"
  - ".agents/**"
  - ".cursor-plugin/**"
  - "src/mcp/resources/generated/**"
---

# Changing a plugin

1. Edit the package under `plugins/<name>/`.
2. Raise `version` in `plugins/<name>/.claude-plugin/plugin.json`: minor for a
   new skill or rule file, patch for a text change. One bump for each plugin
   touched.
3. `npm run gen:plugins` to try the result. Committing the output is optional:
   the release regenerates it.

Generated, never edited: `.claude-plugin/<name>/`, `harness/**`, `.agents/`,
`.cursor-plugin/`, `src/mcp/resources/generated/agent-context.ts`. The list that
counts is in `.gitattributes` (`merge=tea-rags-generated`). Written by hand:
`.claude-plugin/marketplace.json` and `.claude-plugin/.benchmarks/`.

## Why

Clients update a plugin by its version. Without a bump the new text never
reaches them. The hook that enforces the bump was dead for a while because it
looked in the old directory (bd tea-rags-mcp-jc08e), so do not take its silence
as proof. A hand edit in a generated package lives until the next run of the
generator.

## Verify

`git diff --cached --name-only | grep '^plugins/'` lists a `plugin.json` for
every plugin with other changes.

Full rules: `.claude/rules/plugin-sources.md`, `plugin-versioning.md`.
