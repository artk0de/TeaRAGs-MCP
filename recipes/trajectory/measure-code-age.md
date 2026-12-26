---
when:
  - rank or filter code by how recently it changed
  - code untouched for months is reported as recent
  - show how many days ago a file was last committed
  - add a signal or report that favours long untouched legacy code
  - a search limited to code changed this week returns files untouched for
    months
when_on_review:
  - the diff adds or changes code that reads ageDays or lastModifiedAt
  - the diff adds a signal, filter or report based on how recently code changed
what:
  Derive age from lastModifiedAt at query time with the age-derivation helpers
  and the request's clock (ctx.now or nowSec), never read the stored ageDays
  stamp
tags: [signal, git, filter]
paths:
  - "src/core/domains/trajectory/**"
  - "src/core/api/internal/**"
---

# How old is this code

`git.*.ageDays` is written during enrichment and then frozen. A file that is not
enriched again keeps the age it had that day.

```ts
import { ageDaysFromStamp, nowEpochSeconds } from "./age-derivation.js";

const age = ageDaysFromStamp(
  chunk.lastModifiedAt,
  ctx?.now ?? nowEpochSeconds(),
);
```

- A derived signal lists `lastModifiedAt` in `sources` and sets
  `ageDerivation: AGE_DERIVATION`, as `AgeSignal` does.
- `domains/explore` must not import a trajectory. It gets age through that
  capability, as `Reranker` does.
- `undefined` means no history. `lastModifiedAt: 0` is the marker of a chunk no
  commit touched, so a range on the stamp needs a lower bound above 0.
- A filter preset may still say `git.file.ageDays`: the compiler rewrites it to
  the stamp and mirrors the percentile, p75 of age being p25 of the stamp.
- Take the level from the request. A file can be old while its chunk is new.

Why: 8,666 chunks were stamped as at most 7 days old and only 3,980 were
(tea-rags-mcp-9ot33). Filters on the stamp failed three more times: at 0 days
(7fx3, 9mwny) and at chunk level (qe6o).

Verify: `tests/core/domains/explore/reranker-age-overlay.test.ts` and
`tests/core/domains/trajectory/git/filters.test.ts`; use a payload whose
`ageDays` contradicts its `lastModifiedAt`.
