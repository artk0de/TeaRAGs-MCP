---
when:
  - keep test code out of search results or rankings
  - fixtures and test helpers rank as production code
  - tell test code from production code in search results or a report
  - hide specs from a report of dead or most changed code
  - a condition keeping only non-test code now returns an empty page
when_on_review:
  - the diff adds or changes a filter condition on isTest
  - the diff adds a query, ranking or report meant for production code only
  - the diff adds or changes code that recognizes test files or test chunks
what:
  Use TEST_EXCLUSION_FILTER_CONDITIONS or an isTest must_not preset condition,
  never match isTest = false or list path globs
triggers:
  - 'key: "isTest", match'
check: "TEST_EXCLUSION_FILTER_CONDITIONS"
tags: [filter, tests, search]
paths:
  - "src/core/domains/trajectory/**"
  - "src/core/domains/explore/**"
  - "src/core/api/internal/**"
---

# Leaving tests out

`isTest` is written only when true. A condition `isTest = false` matches
nothing, so the search returns an empty page.

In a filter preset:

```ts
{ signal: "isTest", op: "eq", value: true, occur: "must_not" },
```

In a hand-built Qdrant filter:

```ts
import { TEST_EXCLUSION_FILTER_CONDITIONS } from "../static/test-exclusion.js";

return { must_not: [...TEST_EXCLUSION_FILTER_CONDITIONS] };
```

For a payload already in memory call `isTestPayload(payload)` from the same
file. It decides exactly as the query does.

The set has two conditions. The second reads the codegraph `skippedAs` stamp and
covers indexes built before the flag looked at directories. The preset compiler
adds it for you.

A new test layout goes to `src/core/domains/language/<lang>/test-files.ts`, not
beside the filter.

Why: two classifiers disagreed, and shared `__helpers__` fixtures led every
churn-weighted ranking (tea-rags-mcp-9ty5z).

Verify: `tests/core/domains/trajectory/static/` and a fixture under `tests/`
whose file name does not look like a test.
