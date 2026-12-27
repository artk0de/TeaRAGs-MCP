---
when:
  - find all stored chunks of a given file
  - select or delete the points that belong to a list of files
  - look up chunks by an exact symbol name
  - a filter by file path takes seconds on a big collection
  - looking up one method by its id takes seconds on a large collection
when_on_review:
  - the diff adds or changes a Qdrant filter on relativePath, relativePathExact,
    symbolId, parentSymbolId or memberSymbolIds
what:
  Build exact conditions on relativePath and symbolId with
  exactMatchOnTextIndexed or anyOfOnTextIndexed, never with a bare match.value
  or match.any
triggers:
  - 'key: "relativePath", match: { value'
  - 'key: "relativePath", match: { any'
  - 'key: "symbolId", match: { value'
  - 'key: "symbolId", match: { any'
  - 'key: "parentSymbolId", match: { value'
check: "OnTextIndexed("
tags: [qdrant, search, performance]
paths:
  - "src/core/adapters/qdrant/**"
  - "src/core/domains/**"
  - "src/core/api/internal/**"
---

# Matching a path or a symbol exactly

`relativePath`, `symbolId`, `parentSymbolId` and `memberSymbolIds` carry a text
index. It does not serve `match.value` or `match.any`: the answer is right, but
Qdrant reads the payload of every point.

One value:

```ts
import { exactMatchOnTextIndexed } from "../../../adapters/qdrant/filters/index.js";

const filter = { must: exactMatchOnTextIndexed("relativePath", relativePath) };
```

A set of files has a faster key, `relativePathExact`, but not every collection
is ready for it. Ask first, and keep the pairs as the other branch (helpers in
`adapters/qdrant/filters/relative-path-exact.ts`):

```ts
const keyword = await qdrant.servesRelativePathExact(collectionName);
const filter = keyword
  ? relativePathExactFilter(files)
  : {
      should: files.map((file) => ({
        must: exactMatchOnTextIndexed("relativePath", file),
      })),
    };
```

- Never use `relativePathExact` without that question. A point written by an
  older build lacks the key, the filter skips it silently, and a delete leaves a
  stale chunk behind.
- Return early on an empty set: both set helpers throw on it.
- Cut a long set with `relativePathExactGroups`.

## Why

On 22 415 points one bare `match.value` took 677–1002 ms, the pair 2 ms (bd
tea-rags-mcp-ivp12). Nothing failed, so it lived through six schema versions.
The set key and its gate: bd tea-rags-mcp-ejio7.

## Verify

`npx vitest run tests/core/adapters/qdrant/text-indexed-keys-guard.test.ts`
