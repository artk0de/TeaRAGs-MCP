---
when:
  - open or delete the graph database of a collection
  - the graph is empty although indexing has just succeeded
  - a second database file without a version suffix appears next to the real one
what:
  Address graph databases by PhysicalCollectionName, resolved from the alias
  once at the entry; never cast an alias or a user-supplied name to it
tags: [call_graph, duckdb, collections]
strength: must
paths:
  - "src/core/domains/trajectory/codegraph/**"
  - "src/core/domains/ingest/**"
  - "src/core/domains/maintenance/**"
  - "src/core/adapters/duckdb/**"
  - "src/core/api/internal/**"
---

# Which name opens the graph

Users and Qdrant searches use the alias `code_x`. The graph file belongs to one
generation: `code_x_v3.duckdb`. A new generation gets a new file.

1. Accept `PhysicalCollectionName`
   (`src/core/contracts/types/collection-identity.ts`) in every signature that
   leads to a graph file. A plain string then does not compile.
2. Resolve it with the functions of
   `src/core/primitives/ids/collection-identity.ts`, once, where the run or the
   request begins, and pass it on.
3. No `as PhysicalCollectionName` outside that module and test setup.
4. During a full reindex the target generation differs from the one the alias
   points at. Write to the target, not to what the alias resolves to.
5. When a generation is replaced, its graph file goes with it.

Opening by the alias does not fail by itself: DuckDB creates an empty
`code_x.duckdb`. Recovery once read such a file and marked chunks as finished
without any graph values (xjkvw). `CodegraphDbFiles#writablePathFor` now refuses
to create it beside versioned files, but it cannot recognize an alias that has
no versioned file yet.

Verify with a test whose alias and physical name differ. A test that uses one
name for both passes with the defect.
