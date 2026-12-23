---
when:
  - drop a chunk because it is too small to be useful
  - text search finds a line that semantic search never returns
  - change which rows the chunking engine leaves for the rest of a class or file
  - comments and constants between two functions cannot be found by any search
  - stop emitting tiny two-line pieces as separate chunks
what:
  Give every non-blank row exactly one owning chunk and hand rows no child takes
  to the remainder planner; a fragment under the size floor merges, it is not
  dropped
tags: [chunker, coverage]
strength: must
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
