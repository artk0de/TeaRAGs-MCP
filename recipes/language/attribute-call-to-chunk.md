---
when:
  - decide which method a call inside nested classes or functions belongs to
  - a class appears as a caller next to its own method for the same call
  - record one more fact found in a function body, such as the type of a
    variable
  - collect the calls of a new programming language for the code graph
  - an outer function or class shows all the callees of everything nested inside
    it
when_on_review:
  - the diff adds or changes code that assigns calls, bindings or other facts of
    a file to its chunks or symbols by line
  - the diff adds a walker that builds the chunks of a file extraction
  - the diff adds a kind of fact to the per-chunk extraction result
what:
  Give each call to the innermost definition with assignCallsToInnermostChunks;
  never collect every definition whose lines contain the call
triggers:
  - "cr.startLine >= c.startLine"
  - "call.startLine >= chunk.startLine"
check: "assignCallsToInnermostChunks("
tags: [language, walker, call_graph]
paths:
  - "src/core/domains/language/*/walker/**"
  - "src/core/domains/language/kernel/**"
---

# One call has one owner

Line ranges nest: a call in a method also lies in the lines of its class.

```ts
// src/core/domains/language/typescript/walker/walker.ts
const callOwnership = assignCallsToInnermostChunks(calls, input.chunks);
```

1. Collect the calls of the file once, then ask the helper from
   `src/core/domains/language/kernel/assign-calls-to-chunks.ts` for the owners.
2. Attribute variable types, assigned names and other facts of a body to the
   same innermost owner. The resolver reads them beside the call.
3. Definitions that share one id on purpose, such as a Python property and its
   setter, need their extra ranges added first. The symbol list keeps the first
   range only, so calls in a setter went to the class (m99j1.1.76).

Filtering calls by `startLine >= chunk.start && startLine <= chunk.end` copies
the call to every enclosing level and inflates the caller counts by the nesting
depth. The same defect was fixed in Ruby (8fnu), TypeScript (otjs) and Python
(invuy).

Verify: `class C { m() { foo() } }` gives one edge, from `C#m`.
