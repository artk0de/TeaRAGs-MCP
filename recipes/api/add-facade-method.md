---
when:
  - add an operation to the search or index API of the core
  - an existing search or index operation of the core API gets more behaviour
  - the rules of a search or index operation of the core API change or a bug in
    it is fixed
  - a new facade is created in the core API
  - a facade of the core API is split or restructured inside
when_on_review:
  - the diff adds a method to ExploreFacade, IngestFacade or another class in
    api/internal/facades
  - the diff adds statements to the body of an existing facade method
  - the diff adds a facade class or moves code between a facade and its private
    methods
what:
  Let the ExploreFacade or IngestFacade method validate and delegate; put the
  pipeline into an Ops class and the search or aggregation into a strategy or
  query
tags: [facade, layering]
paths:
  - "src/core/api/internal/facades/**"
  - "src/core/api/internal/ops/**"
---

# A new facade method

```ts
async findSimilar(request: FindSimilarRequest): Promise<ExploreResponse> {
  validateFindSimilarRequest(request);
  return this.exploreOps.findSimilar(request);
}
```

First "yes" decides where the work goes:

1. Searches, ranks or scrolls chunks: a strategy in
   `src/core/domains/explore/strategies/`.
2. Summarises stored data without a vector search: a query class in
   `src/core/domains/explore/queries/`.
3. Changes collections or steers indexing: an Ops class in
   `src/core/api/internal/ops/`.

Resolving the collection, checking the model, loading stats and embedding the
query are Ops work in every case.

Two shapes to avoid:

- A `private async` pipeline step on the facade. It keeps the public method
  short and the facade fat.
- A validator longer than five lines inline. Export it as
  `validate<Name>Request` from the bottom of the facade file.

## Why

`ExploreFacade` reached 635 lines when three methods brought their logic along.
The first cleanup only turned it into private helpers and left 478 lines.

## Verify

The facade test checks delegation; the logic is tested on the Ops, strategy or
query class. Pass fakes through the constructor: a field replaced on the facade
afterwards is not seen by the Ops object that captured it.

Full rule: `.claude/rules/facade-discipline.md`.
