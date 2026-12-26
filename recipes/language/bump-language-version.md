---
when:
  - the parsing, chunking or call resolution of a language gets more behaviour
  - code or comments of a language are edited, moved or renamed with the same
    output
  - support for a new programming language is added
  - a step of a language's walker, call resolver or chunking hooks is removed or
    reordered
  - a bug in how a language is parsed, chunked or linked in the code graph is
    fixed
when_on_review:
  - the diff changes code of a language's walker, resolver, vocabulary or
    chunking hooks, comment-only and move-only edits included
  - the diff changes the language kernel, the shared chunker, the symbol id
    composition or the materialized tree
  - the diff changes a version number in a capability.ts or edits
    version-pins.json
  - the diff adds a language directory
what:
  Bump the version axis whose output moved, chunking or walker, then run npm run
  pin:lang-versions in the same commit; for identical output only re-pin and say
  why
tags: [language, versioning, index_drift]
paths:
  - "src/core/domains/language/**"
  - "src/core/domains/ingest/pipeline/chunker/**"
  - "src/core/domains/trajectory/codegraph/hierarchy-view/**"
  - "src/core/domains/trajectory/codegraph/inherited-member-definer.ts"
  - "src/core/domains/trajectory/codegraph/symbols/{resolution-runner,import-channels,inheritance-edges,self-dispatch-discovery}.ts"
  - "src/core/primitives/ids/symbolid/**"
  - "src/core/adapters/tree-sitter/materialize.ts"
---

# The version of a language's output

The number decides which command an owner of an existing index is told to run.

| Moved                                           | Bump                    | Costs the user       |
| ----------------------------------------------- | ----------------------- | -------------------- |
| Chunk boundaries, hooks, symbol ids             | `versions.chunking`     | full reindex         |
| Extraction, resolver chain, dispatch            | `versions.walker`       | graph recompute only |
| Kernel, shared chunker, resolution runner       | `sharedVersions.<axis>` | same, all languages  |
| Nothing: move, rename, comment, faster same out | none                    | nothing              |

1. Language numbers live in `<lang>/capability.ts`, shared ones in
   `kernel/capability.ts`.
2. Run `npm run pin:lang-versions` after the final formatting and commit
   `version-pins.json` together with the change.
3. No bump: write `Versions: unchanged — <why the output cannot have moved>` in
   the commit body. For a resolver the proof is an equal edge count from the
   measuring script, not a reading of the diff.
4. If the supported level changed, edit the descriptor text and run
   `npm run gen:lang-compat`.
5. One bump per release is enough; do not raise the number on each commit of a
   branch.

The wrong axis has a price. `chunking` for a resolver fix makes the user rebuild
all embeddings; `walker` for a chunk change recommends a recompute that does not
touch the chunks. No bump at all leaves an old index that everybody believes is
current.

Check: `npx vitest run tests/core/domains/language/capability`. Rules:
`.claude/rules/language-capability-sync.md`,
`.claude/rules/index-format-versions.md`.
