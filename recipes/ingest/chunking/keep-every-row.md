---
when:
  - drop or merge chunks that are too small to be useful
  - text search finds a line that semantic search never returns
  - change which lines of a class or file end up in which chunk
  - comments and constants between two functions cannot be found by any search
  - give constants, fields or another kind of code chunks of their own
when_on_review:
  - the diff adds or changes a condition that drops, filters or merges chunks,
    such as a minimum content length
  - the diff changes how bodyChunks, excludedRows, lineRanges or the container
    remainder is computed
  - the diff adds, removes or re-ranges a chunk that is emitted for a kind of
    syntax node
  - the diff changes the node types in childChunkTypes, alwaysExtractChildren or
    keepShortChildChunkTypes
what:
  Give every non-blank row exactly one owning chunk and hand rows no child takes
  to the remainder planner; a fragment under the size floor merges, it is not
  dropped
tags: [chunker, coverage]
paths:
  - "src/core/domains/ingest/pipeline/chunker/**"
  - "src/core/domains/language/*/chunking/**"
---

# No lost rows

- Rows of a container that no child takes: the engine emits one remainder
  (`planContainerRemainder` in `chunker/container-remainder.ts`). Top-level rows
  go through `TreeSitterChunker#withModuleRemainder`. Do not emit such a chunk
  from a hook.
- A hook that writes `ctx.bodyChunks` owns the whole container, so it owes every
  row of it. No remainder follows.
- `excludedRows` is a promise: set a prefix for the child that carries the row.
- A named member shorter than the floor of 50 characters still needs a chunk, or
  `find_symbol` cannot find it.
- A chunk of separate runs declares `lineRanges`. Its start and end alone would
  claim the rows between.

Why: this is the chunker's most repeated defect. Python lost 8.45 percent of its
code lines (bd tea-rags-mcp-deoki). The same loss followed in TypeScript class
bodies (bd tea-rags-mcp-xiki8, tea-rags-mcp-gkvvo), Ruby classes (bd
tea-rags-mcp-30qdc, tea-rags-mcp-0td4h) and top-level code (bd
tea-rags-mcp-mpen8). The first fixes gave some rows to two chunks (bd
tea-rags-mcp-5ndal).

Verify: `row-ownership.test.ts` and `file-line-coverage.test.ts` in
`tests/core/domains/ingest/pipeline/chunker/`. Add your construct there. A test
that checks only the emitted chunks stays green while rows vanish.
