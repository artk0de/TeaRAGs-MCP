---
when:
  - compute embeddings for text that is stored in or compared with a project's
    index
  - search in one project works and in another returns nonsense or a model
    mismatch
  - check whether the embedding service of a project is alive
  - add an operation that embeds user text and searches whichever project the
    caller names
  - a new lookup ranks much worse than plain search for the same words
when_on_review:
  - the diff adds or changes a call of embed or embedBatch
  - the diff passes an embedding provider or a model guard to a search, a class
    or a callback
  - the diff adds or changes a health check of the embedding provider of a
    project
what:
  Take the provider from the collection's own binding
  (collectionEmbeddings.forCollection), never from the server process, and wrap
  it in queryEmbeddingProvider before embedding a query
triggers:
  - "mbeddings.embed("
check: "queryEmbeddingProvider("
tags: [embedding, registry, search]
paths:
  - "src/core/api/internal/**"
  - "src/core/domains/explore/**"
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

## A query

```ts
const { embedding } = await queryEmbeddingProvider(embeddings).embed(
  text,
  READ_PATH_EMBED,
);
```

A provider embeds documents by default. Some models need another prefix for a
query; without the wrapper the vectors are still valid, only the ranking is
quietly worse. Text that is stored (chunks, recipes) goes through the plain
provider.

## Why

Queries were embedded with the model of the shell that started the server, then
compared with vectors of another model. The answers were bad, not failed (bd
tea-rags-mcp-b91f5).

## Verify

Test with two collections bound to two fake providers and expect each query to
reach its own.
