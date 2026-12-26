---
when:
  - compute or store a value for each function, method or class, such as its
    number of callers
  - two functions with the same name in different files show the same fan-in
  - a small main function ranks among the most connected ones
  - query the most called functions from the call graph with SQL
  - asking for the callers of a method mixes in callers of other methods with
    the same name
when_on_review:
  - the diff adds a Map or Set with one entry per function, method or class
  - the diff adds SQL that groups, joins or filters by a symbol id column
  - the diff looks up a definition, a caller or a signal by symbol id
what:
  Identify a method by file and symbol id together, with fileScopedSymbolKey in
  code and rel_path plus symbol_id in SQL, never by the symbol id alone
triggers:
  - 'GROUP BY target_symbol_id"'
  - 'GROUP BY source_symbol_id"'
  - "ymbolId}`"
check: "fileScopedSymbolKey("
tags: [call_graph, symbol_id, duckdb]
paths:
  - "src/core/domains/trajectory/codegraph/**"
  - "src/core/adapters/duckdb/**"
  - "src/core/api/internal/**"
---

# A symbol id is unique only within its file

Many files declare `main`, `setup` or `Props`.

```ts
// src/core/domains/trajectory/codegraph/symbols/chunk-signal-settlement.ts
signalsByFileScopedSymbol.get(
  fileScopedSymbolKey({ relPath, symbolId: ownerSymbolId }),
);
```

1. In code import `fileScopedSymbolKey` from
   `src/core/contracts/types/codegraph-symbols.ts`; do not glue the parts
   yourself.
2. In SQL group and join by both columns: `target_rel_path, target_symbol_id`
   for incoming edges, `source_rel_path, source_symbol_id` for outgoing ones.
3. Take the file from the edge or the symbol row. Do not look it up from the
   name afterwards.
4. When a tool receives a bare id with several definitions, answer per file or
   ask for the path; do not merge them.

Merging is silent, since every number looks plausible. Three unrelated `main`
functions shared a fan-out of 543 and took slots in the results for oversized
methods (xtdkq). `trace_path` (oxnvl) and PageRank (4g9ga) had to be fixed for
the same reason.

Verify with two files that declare the same name and have different callers.
