---
when:
  - split the body of a class or a test block into chunks in a special way
  - lines of a class are in no search chunk at all
  - a comment above a method is lost or repeated in two chunks
  - a chunking step never runs although it is registered
  - group the declarations of a model or component into one chunk each
what:
  Write bodyChunks and set skipChildren only in the hook that owns the whole
  container, size groups with bodyChunkContentBudget, and leave the remaining
  rows to the engine
tags: [chunking, language]
strength: must
paths:
  - "src/core/domains/language/*/chunking/**"
  - "src/core/domains/ingest/pipeline/chunker/hooks/**"
---

# A chunking hook

The first hook that fills `ctx.bodyChunks` claims the container, and the hooks
after it do not run.

1. Position in `<lang>/chunking/index.ts`: node filters, then comment and
   metadata hooks, then test or DSL scopes, then the generic class body.
2. A comment hook never writes `bodyChunks`. It puts a row into `excludedRows`
   only together with a prefix for the child that takes the row.
3. A hook that claims sets `ctx.skipChildren = true` and answers for every row
   of the container, a lone field between two methods included. Fold a group
   that is too small into its neighbour; do not drop it (xiki8).
4. The size limit is `bodyChunkContentBudget(ctx.config)`, not `maxChunkSize`:
   it leaves room for the header the engine puts on top.
5. Do not emit a chunk only to keep the rest of a class or module searchable.
   The engine emits one remainder with the uncovered rows.
6. Several chunks with one symbol id are intended. Do not make the ids unique.

Wrong row accounting loses code without an error: the file is indexed, only the
search never finds those lines. The top-level `if` blocks and ambient modules of
TypeScript were lost like that (mpen8).

Verify with a test that takes the union of the chunks' line ranges and compares
it with the file. Boundaries move, so bump the `chunking` version. Full
contract: `.claude/rules/chunker-hooks.md`.
