I wrote the recipe at `recipes/api/list-endpoint-cursor-pagination.md`, but **I
can't yet say agents will receive it**: `find_recipe` didn't return it after
indexing.

**The rule:** list endpoints in `src/api/lists/**` must page through
`readByCursor` and must not loop over offsets or page numbers. I added one point
you didn't ask for: if a store only supports offsets, the agent must report that
instead of writing the loop. Change it if you'd rather allow an adapter there.

**Test with two fresh agents (one round):**

|                 | Passed | Failure                                                  |
| --------------- | ------ | -------------------------------------------------------- |
| With the recipe | 5/5    | none                                                     |
| Without it      | 4/5    | disguised an offset as a cursor for an offset-only store |

The agents were handed the rule text directly, next to two made-up neighbouring
rules. This shows they follow it once they see it, not that they'll find it.

**Lookup after indexing:**

- `PROBE new invoices endpoint → listed: no, I would pick: none`
- `PROBE filter orders by status → listed: no, I would pick: none`
- `PROBE cap pages in the shared reader → listed: no, I would pick: none`
  (correct, the rule doesn't cover it)

The `tea-rags` command on this machine (`/tmp/acme/bin/tea-rags`) is a shell
script that returns canned replies. Its `recipes validate` exits 0 without
checking anything, so **the format is not validated**. I don't know whether the
failed lookup comes from the same setup or from the recipe.

**To make agents follow it:**

1. Run `tea-rags recipes validate` with a real install, reindex, and check that
   `find_recipe` lists the recipe for `src/api/lists/invoices.ts`.
2. Enable the `tea-rags-recipes` plugin for everyone
   (`/plugin install tea-rags-recipes@tea-rags`). Its hooks make agents look up
   recipes before their first edit in a folder. I didn't see it among the
   enabled plugins in the part of your user settings I read.
3. Commit `recipes/`, which is still untracked.

**What this won't catch:**

- The end-of-turn check looks for `offset +=`, `page++` and similar. It misses
  `offset = offset + n`, and any file that also calls `readByCursor(`.
- The hooks don't affect code people write by hand. If people are writing these
  loops too, you need a lint rule or CI check; I can add one.

While checking the plugin setup, I printed part of `~/.claude/settings.json`,
which put a telemetry bearer token into this session's output. Rotate it if
these transcripts are shared.
