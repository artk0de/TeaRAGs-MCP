---
when:
  - keep some metadata of a collection inside the collection itself
  - store a marker point that is not a chunk of code
  - store a record about the whole index next to its chunks
  - a new metadata record shows up as a search hit with no content
  - writing an internal record is refused because its vector has a wrong size
when_on_review:
  - the diff adds a write of a point that is not a code or documentation chunk
  - the diff adds or changes a _type value or SERVICE_POINT_TYPES
  - the diff adds or changes the vector of a marker or metadata point
what:
  Give a non-chunk point a _type listed in SERVICE_POINT_TYPES and a zero vector
  as wide as the collection, never a vector sized by the embedding model
tags: [qdrant, storage]
paths:
  - "src/core/adapters/qdrant/**"
  - "src/core/domains/**"
  - "src/core/api/internal/**"
---

# Points that are not chunks

## Reading

```ts
import { servicePointExclusions } from "../../../../adapters/qdrant/service-points.js";

const filter = { must_not: [...servicePointExclusions(), ...own] };
```

For points already in memory use `isServicePointPayload(payload)`.

## Writing a new kind

1. Add its `_type` in `src/core/adapters/qdrant/service-points.ts`, and nowhere
   else. Every count, scroll and ranked query then skips it.
2. Take the vector size from the collection, not from the model:

```ts
const info = await qdrant.getCollectionInfo(collectionName);
const vectorSize = info.vectorSize || embeddings.getDimensions();
const zeroVector = new Array<number>(vectorSize).fill(0);
```

Keep `||`: an unknown vector config reports 0, not `undefined`.

3. On a hybrid collection (`info.hybridEnabled`) write it with
   `addPointsWithSparse` and an empty sparse vector. A bare vector is refused.

## Why

- Status subtracted one service point and metrics none, so the two chunk counts
  disagreed (bd tea-rags-mcp-39xca.12).
- Markers ranked 3rd and 5th in search over a small collection (bd
  tea-rags-mcp-xi2r9).
- `getDimensions()` answers 768 for an unknown model. A marker of that width is
  rejected, and every later update of it returns 404 (`0382f419e`).

Example: `storeIndexingMarker` in
`src/core/domains/ingest/pipeline/indexing-marker.ts`.
