---
when:
  - a function is too long for one chunk
  - half of a long method comes back without its class or its signature
  - split long content into several chunks
  - a huge function or switch statement gets truncated when it is embedded
  - put a whole object or several small declarations into one chunk that still
    fits the embedding model
when_on_review:
  - the diff adds or changes a comparison of a chunk's length with a size limit
    or a budget
  - the diff adds or changes a split of one symbol into several chunks, or the
    numbering of its parts
  - the diff changes how a chunking hook accumulates members into one body chunk
  - the diff changes the header or signature text that is put in front of a part
what:
  Leave the cut to AstSymbolSplitter or enforceMaxChunkSize and size hook output
  with bodyChunkContentBudget, never compare with maxChunkSize or number the
  parts yourself
triggers:
  - "length > config.maxChunkSize"
  - "length > ctx.config.maxChunkSize"
  - "length <= ctx.config.maxChunkSize"
check: "bodyChunkContentBudget("
tags: [chunker, symbol_id]
paths:
  - "src/core/domains/ingest/pipeline/chunker/**"
  - "src/core/domains/language/*/chunking/**"
---

# Content over the size limit

```ts
const budget = bodyChunkContentBudget(config); // from contracts/types/chunker.ts
```

- The engine cuts a symbol between statements (`AstSymbolSplitter`). The
  post-pass `TreeSitterChunker#enforceMaxChunkSize` cuts by line what is still
  too large, and every emission path ends in it.
- Parts are `<symbolId>#partN`, numbered once per symbol, with the whole symbol
  as parent. They keep the `chunkType`.
- Every part opens with the headers of its containers, and every part after the
  first repeats the signature. The budget has to pay for both. A hook that fills
  `maxChunkSize` is cut again by line.
- A body chunk that can still overflow sets `contextPrefix`, and `partHeader`
  for a row to repeat.

Why: numbering restarted for each chunk, so one symbol got two `#part1` (bd
tea-rags-mcp-y5vx4). Ruby groups filled the whole limit, and their tails lost
the class header (bd tea-rags-mcp-j4jrn). Some parts held only a doc comment (bd
tea-rags-mcp-ic5mv). Such parts exist in the index but answer no query.

Verify: `oversized-symbol-split.test.ts` and `container-header-tails.test.ts`.
Assert the first rows of the last part, not only the number of parts.
