---
when:
  - turn a search phrase into a vector
  - compare what the user typed with indexed chunks
  - embed text that will be matched against stored documents
  - a new lookup ranks much worse than plain search for the same words
  - relevance dropped noticeably on one new search path and nothing raised an
    error
what:
  Wrap the provider in queryEmbeddingProvider before embedding a query, so the
  model's query prefix applies
triggers:
  - "mbeddings.embed("
check: "queryEmbeddingProvider("
tags: [embedding, search]
strength: must
paths:
  - "src/core/api/internal/**"
  - "src/core/domains/explore/**"
---

# Embedding a query

```ts
import { queryEmbeddingProvider } from "../../../adapters/embeddings/base.js";

const { embedding } = await queryEmbeddingProvider(embeddings).embed(
  text,
  READ_PATH_EMBED,
);
```

A provider embeds documents by default. Some models need another prefix for a
query; without the wrapper the vectors are still valid, only the ranking is
quietly worse.

Text that is stored (chunks, recipes) goes through the plain provider.

Example: `src/core/api/internal/ops/explore-ops.ts`.
