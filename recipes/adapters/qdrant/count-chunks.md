---
when:
  - tell how many chunks a collection holds
  - two commands report chunk counts that differ by one or two
  - go through all stored chunks of a project
  - status reports two more chunks than search can actually find
  - compute the average chunks per file, starting from the total
when_on_review:
  - the diff adds or changes a count of the points of a collection or a use of
    pointsCount
  - the diff adds or changes a scroll or vector query over the chunks of a
    collection
what:
  Exclude the service points with chunkPointsFilter or servicePointExclusions
  from adapters/qdrant/service-points; never subtract one
triggers:
  - "ointsCount - 1"
  - "points_count - 1"
check: "chunkPointsFilter("
tags: [qdrant, status]
paths:
  - "src/core/domains/**"
  - "src/core/adapters/qdrant/**"
  - "src/cli/**"
  - "src/core/api/internal/**"
---

# Counting and scanning chunks

```ts
import { chunkPointsFilter } from "../../../adapters/qdrant/service-points.js";

const chunksCount = await this.qdrant.countPoints(
  collectionName,
  chunkPointsFilter(),
);
```

| Need                        | Helper                                               |
| --------------------------- | ---------------------------------------------------- |
| a chunk count               | `chunkPointsFilter()`                                |
| own filter for a scroll     | `must_not: [...servicePointExclusions(), …]`         |
| points already read         | `isServicePointPayload(point.payload)`               |
| a new kind of service point | add its `_type` to `SERVICE_POINT_TYPES`, only there |

Ranked queries go through `QdrantSearchExecutor`, which excludes them already.
`pointsCount` of the collection info is the raw total. It fits a cost estimate,
not a number for the user.

Why: a collection also holds the indexing marker and the schema metadata point.
Status subtracted one, metrics subtracted none, and the recompute saw a third
number (bd tea-rags-mcp-39xca.12). Both points carry vectors, so a query without
the filter ranked them among the results (bd tea-rags-mcp-xi2r9).

Verify: put both service points into the test collection and compare the counts.
