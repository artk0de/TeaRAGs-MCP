---
when:
  - read, write or delete the data stored for a project's index
  - the graph is empty although indexing has just succeeded
  - add a step to indexing that stores data for the index being built
  - graph queries return nothing after a forced reindex although search still
    works
  - data computed during a full reindex ends up in the old version of the index
when_on_review:
  - the diff adds or changes a function that takes a collection name and opens,
    writes or deletes data stored for it
  - the diff adds or changes a value typed PhysicalCollectionName or
    CollectionAlias, a cast to one included
  - the diff adds an indexing step that stores data under a collection name
what:
  Resolve the alias once with resolvePhysicalCollection and pass the
  PhysicalCollectionName on; never cast a string to it or hand the alias to
  storage
triggers:
  - "as PhysicalCollectionName;"
  - "as PhysicalCollectionName)"
  - "as PhysicalCollectionName,"
check: "resolvePhysicalCollection("
tags: [qdrant, codegraph, collection]
paths:
  - src/core/domains/ingest/**
  - src/core/domains/trajectory/codegraph/**
  - src/core/domains/maintenance/**
  - src/core/adapters/duckdb/**
  - src/core/api/internal/**
---

# Alias or physical name

```ts
import { resolvePhysicalCollection } from "../../../primitives/ids/collection-identity.js";

const target = resolvePhysicalCollection(
  name,
  await this.qdrant.aliases.listAliases(),
);
```

- `CollectionAlias` (`code_x`) names the project. Registry, snapshot and
  quarantine files use it.
- `PhysicalCollectionName` (`code_x_v7`) names one version. Codegraph files,
  worker routing and daemon calls use it.
- Resolve at the start of the operation, as
  `ReindexPipeline#prepareReindexContext` does, and pass the typed value down. A
  bare `string` parameter loses the check.
- `resolvePhysicalCollection(name, [])` is only for a name known to be concrete.

During a full reindex the target version differs from the one the alias points
at. Write to the target, not to what the alias resolves to.

Why: Qdrant accepts both names, so a mix-up works there. The codegraph pool
opened `<alias>.duckdb`, a file no reader looks at. 7 of 44 projects wrote graph
data into such a shadow, without any error (bd tea-rags-mcp-6goqa). Recovery
later made the same mistake (commit `4cb3760f`).

Verify: use an aliased collection in the test, not one whose alias equals its
name. ESLint rejects the cast outside `primitives/ids/collection-identity.ts`.
