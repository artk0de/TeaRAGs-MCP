---
when:
  - one long method comes back as several fragments
  - group or count chunks by the symbol they belong to
  - an outline lists the same function many times
  - count how many results each function contributes, treating huge functions as
    one
  - one huge method takes half the rows of my listing, each a different slice
when_on_review:
  - the diff adds or changes code that groups, counts or deduplicates chunks by
    symbolId
  - the diff adds or changes code that joins the content of several chunks or
    orders chunks by methodLines
  - the diff adds or changes a use of parentSymbolId to find the class that owns
    a chunk
what:
  Fold the parts of an oversized symbol with splitFragmentBase before grouping
  by symbolId, never group on the raw id or cut it with a regex
triggers:
  - '#part\d'
  - '#part(\d'
check: "splitFragmentBase"
tags: [search, symbol-id]
paths:
  - "src/core/domains/explore/**"
---

# Chunks of one split symbol

The chunker stores an oversized symbol as `name#part1` ... `name#partN`, each
with `parentSymbolId` set to the symbol, not to its class.

```ts
import { splitFragmentBase } from "./chunk-grouping/index.js";

const symbolId =
  splitFragmentBase(chunk.payload) ??
  (chunk.payload.symbolId as string | undefined);
```

- It checks the id against `parentSymbolId`, so a real member that happens to
  end in `#part2` is left alone.
- The owning class is `memberOwnerOf(symbolId)`, because `parentSymbolId` of a
  part is the symbol itself.
- Parts repeat a context prefix. Join them through `splitFragmentOwnRows`, or
  lines are duplicated.
- All parts carry the same `methodLines`. Order by it and one method fills the
  candidate window.

Why: find_symbol returned three conflicting fragments of one method
(tea-rags-mcp-lyv7k), and rank_chunks at limit 14 gave 3 real hits and 11
two-line methods (s9vgb).

Verify: `tests/core/domains/explore/symbol-resolve-split-parts.test.ts`.
