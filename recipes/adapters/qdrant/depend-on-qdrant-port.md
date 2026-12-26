---
when:
  - read or write points of a vector collection from a domain class
  - add a search, a report or an indexing step that reads or writes stored
    chunks
  - an existing class needs one more operation of the vector database
  - a unit test builds a huge fake database client to call one method
  - mocking the vector database for a small class takes dozens of stubbed
    methods
when_on_review:
  - the diff adds a Qdrant dependency to a class or function outside the
    adapter, as a field, parameter or import
  - the diff changes the type of a Qdrant dependency or the allowlist of
    qdrant-ports-direction.test.ts
what:
  Type the dependency as Pick<> of a role interface from
  adapters/qdrant/ports.ts, never as QdrantManager
triggers:
  - 'adapters/qdrant/client.js"'
check: "qdrant/ports.js"
tags: [qdrant, dependency_injection]
paths:
  - "src/core/domains/**"
  - "src/core/api/internal/**"
---

# Depending on Qdrant

```ts
import type { QdrantPointReader } from "../../../adapters/qdrant/ports.js";

export interface RecipeStatsBuilderDeps {
  qdrant: Pick<QdrantPointReader, "scrollWithVectors">;
}
```

Choose the role by concern: `QdrantPointReader`, `QdrantPointWriter`,
`QdrantSearchReader`, `QdrantCollectionCatalog`, `QdrantAliasAdmin` and others.
Only the composition root holds the concrete client.

Verify:
`npx vitest run tests/core/adapters/qdrant/qdrant-ports-direction.test.ts`. Do
not extend its allowlist to make the test pass.
