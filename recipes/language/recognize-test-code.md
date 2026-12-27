---
when:
  - tell test code from production code that shares its file
  - helpers used only by tests show up in the production call graph
  - support the test framework or test file naming of a language
  - treat in-file test blocks as tests in search, chunks and the call graph
  - spec helper files show up as production code in ranking and dead-code
    results
when_on_review:
  - the diff adds or changes a condition that recognizes a test by a file name,
    attribute, macro or call name such as it or describe
  - the diff adds or changes an inline-tests.ts or test-files.ts file, or its
    registration in a language's index.ts
  - the diff makes the walker, the chunker or a filter treat a node or file
    differently because it is a test
what:
  Put the decision in the language's inline-tests.ts for a node and
  test-files.ts for a path, and let the chunker, the filter and the walker read
  that one answer
tags: [language, tests, chunking]
paths:
  - "src/core/domains/language/**"
---

# What counts as test code

| Question                                  | Where                                          |
| ----------------------------------------- | ---------------------------------------------- |
| Is this file a test by its name?          | `testFiles` in `<lang>/test-files.ts`          |
| Is this node a test in a production file? | `isInlineTestNode` in `<lang>/inline-tests.ts` |
| Does another file declare it a test?      | `declaredTestFiles` of the provider            |

1. Hand the node recognizers to the walker composition, as Rust does in
   `src/core/domains/language/rust/index.ts`:

   ```ts
   inlineTests: { isInlineTestNode, fileIsInlineTestOnly },
   ```

   The kernel then hides those subtrees from every collector.

2. Claim the same nodes in the test chunking hook through the same function.
3. Decide on the syntax tree, never on source lines. `cfg(any(test, unix))` is
   not test-only.
4. A call counts as a test only when its shape fits, not just its name. A helper
   named `it` or `context` is ordinary code (c0vdv).
5. Shared code asks `primitives/paths/file-classification`; it never carries its
   own suffix list.

With separate answers a chunk is marked as a test while its functions still
enter the graph and raise the fan-in of production code. A Rust file reached
only through `#[cfg(test)] mod x;` was indexed as production for this reason
(52wk3.10).
