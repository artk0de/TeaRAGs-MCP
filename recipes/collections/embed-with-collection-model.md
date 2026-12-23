---
when:
  - choose which embedding service an operation on a project's index should use
  - search in one project works and in another returns nonsense or a model
    mismatch
  - check whether the embedding service of a project is alive
  - searching a second project fails with a vector dimension mismatch although
    it indexed fine
  - add an operation that embeds user text against whichever project the caller
    names
what:
  Take the embedding provider from the collection's own binding
  (collectionEmbeddings.forCollection), never from the provider the server
  process started with
tags: [embedding, registry]
strength: must
paths:
  - "src/core/api/internal/**"
---

# Embeddings belong to the collection

```ts
const { embeddings, modelGuard } =
  await this.collectionEmbeddings.forCollection(collectionName, {
    embeds: true,
  });
```

One server process answers for every registered project, and each project was
indexed with its own model, dimensions and endpoints. `ExploreOps` gets the
binding in `#embeddingBindingOf` and carries it in the resolved target, so later
steps use `target.embeddings` and `target.modelGuard`.

- In `ExploreOps`, read the resolved target, not `this.embeddings`.
- Code outside it receives a callback `embeddingsForCollection(collectionName)`,
  wired in `src/bootstrap/factory.ts`.
- Ask per call. The resolver caches bindings and rebuilds one when the stored
  identity changes; a copy kept in a field goes stale without a restart (bd
  tea-rags-mcp-t1f10).
- Health checks follow the same rule: the status answer once probed the process
  default while the project used another provider (bd tea-rags-mcp-ay678).

`this.embeddings` is only the fallback for a composition without the resolver.

Before embedding a query, wrap the provider you got in `queryEmbeddingProvider`.

## Why

Queries were embedded with the model of the shell that started the server, then
compared with vectors of another model. The answers were bad, not failed (bd
tea-rags-mcp-b91f5).

## Verify

Test with two collections bound to two fake providers and expect each query to
reach its own.
