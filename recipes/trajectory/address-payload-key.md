---
when:
  - filter or sort by a stored metric
  - a filter on a graph metric returns nothing although the value is there
  - add a search parameter that narrows results by a payload value
  - add a search filter by minimal number of callers or fan-out
  - a list sorted by a number from the call graph comes back empty
when_on_review:
  - the diff adds a Qdrant filter condition or a sort on a payload field
  - the diff adds a search parameter that filters by a payload value
  - the diff changes the payload path of a filter, a sort or a payload index
what:
  Build the payload path with toPhysicalPayloadKey or codegraphSymbolsPayloadKey
  and declare the parameter as a FilterDescriptor, never type a codegraph path
  by hand
triggers:
  - '"codegraph.symbols.'
check: "PayloadKey("
tags: [filter, payload, search]
paths:
  - "src/core/domains/trajectory/**"
  - "src/core/domains/explore/**"
---

# Naming a payload field in a query

A descriptor key is logical. Codegraph values are stored one level deeper:

| Logical                 | Stored                          |
| ----------------------- | ------------------------------- |
| `git.file.commitCount`  | `git.file.commitCount`          |
| `codegraph.chunk.fanIn` | `codegraph.symbols.chunk.fanIn` |

```ts
// symbols/filters.ts
must: [{ key: codegraphSymbolsPayloadKey(level, "fanIn"), range: { gte: value as number } }],

// from any descriptor key
import { toPhysicalPayloadKey } from "../../contracts/signal-utils.js";
const key = toPhysicalPayloadKey(source.logicalKey);
```

Qdrant does not reject an unknown path. It matches nothing.

Put the parameter in the `filters` array of its trajectory. `toCondition` is
probed by `declaredPayloadIndexSet`, which creates the payload index; a
condition built elsewhere works slowly and without one. A parameter that emits a
condition only for some values lists them in `values`.

Why: codegraph filters came back empty twice, first for the path
(tea-rags-mcp-k6xu) and then for the index (6yb8). Later `rank_chunks` sorted by
a key guessed as `git.` and answered `[]` (xf01b).

Verify: `tests/core/domains/trajectory/filter-payload-keys.test.ts` and
`tests/core/api/composition-declared-payload-indexes.test.ts`.
