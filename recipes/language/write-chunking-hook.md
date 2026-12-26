---
when:
  - split the body of a class or a test block into chunks in a special way
  - fields between two methods cannot be found by search in one language only
  - a comment above a method is lost or repeated in two chunks
  - the special chunking of a class or test block has no effect for one language
  - keep comments, decorators or annotations together with the method below them
when_on_review:
  - the diff adds or removes a chunking hook or changes the order of the hooks
    in chunking/index.ts
  - the diff adds or changes a write to bodyChunks, skipChildren, excludedRows
    or methodPrefixes
  - the diff changes how a hook groups, splits or drops the members of a
    container
what:
  Write bodyChunks and set skipChildren only in the hook that owns the whole
  container, give every row of it to a chunk because no remainder follows, and
  size groups with bodyChunkContentBudget
tags: [chunking, language]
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
5. A hook that does not claim the container emits no chunk to keep the rest
   searchable: the engine emits one remainder with the uncovered rows. After a
   hook that claims, the engine emits none.
6. Several chunks with one symbol id are intended. Do not make the ids unique.

Wrong row accounting loses code without an error: the file is indexed, only the
search never finds those lines. The top-level `if` blocks and ambient modules of
TypeScript were lost like that (mpen8).

Verify with a test that takes the union of the chunks' line ranges and compares
it with the file. Boundaries move, so bump the `chunking` version. Full
contract: `.claude/rules/chunker-hooks.md`.
