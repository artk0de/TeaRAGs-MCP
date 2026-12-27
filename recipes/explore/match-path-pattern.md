---
when:
  - a search limited to one file returns chunks of its neighbours
  - a negated path glob is ignored
  - let an existing search or listing be limited to the files a glob names
  - a search with a path glob returns an empty page although files match it
  - a new listing query must honour the user's file location glob exactly
when_on_review:
  - the diff adds a search, listing or query that takes pathPattern
  - the diff adds or changes a comparison of relativePath with a glob
  - the diff changes how many rows are fetched or kept when pathPattern is set
what:
  Treat the Qdrant path condition as a superset and narrow it with
  fetchPathPatternMatches or compilePathPatternMatcher, never trust the
  pre-filter alone
triggers:
  - 'from "picomatch"'
  - "picomatch("
check: "compilePathPatternMatcher("
tags: [search, filter, paths]
paths:
  - "src/core/domains/explore/**"
  - "src/core/api/internal/ops/**"
---

# Enforcing a path glob

The glob reaches Qdrant as a token match on `relativePath`. Wildcards and the
file name are stripped, so `**/enrichment/completion-runner.ts` asks for the
whole directory. That pre-filter is correct but wide.

```ts
import { fetchPathPatternMatches } from "./path-pattern-fill.js";

return fetchPathPatternMatches(ctx.pathPattern, plan, async (fetchLimit) =>
  fetch(fetchLimit),
);
```

`fetchPathPatternMatches` applies the exact matcher and fetches again with a
doubled limit, because narrowing leaves the page short. `plan` says how many
chunks or files fill it.

Code that already holds all its rows needs no refill: match with
`compilePathPatternMatcher` from `src/core/primitives/paths/` and
`keepPathPatternMatches`, as `strategies/symbol.ts` does. Never call picomatch
yourself; the shared matcher fixes the `!` and leading `/` rules.

Why: each search shape got this wrong once: empty pages from rank_chunks
(tea-rags-mcp-50zv), negation ignored by find_similar (47m8), sibling files for
a one-file glob (xf01b).

Verify: `tests/core/domains/explore/strategies/path-pattern-exact.test.ts`.
