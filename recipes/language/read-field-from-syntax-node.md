---
when:
  - extract a type or a name from a syntax node of a new grammar
  - extraction works in unit tests but produces nothing on a real index
  - upgrade a tree-sitter grammar package
  - read one more construct of a language, such as a parameter type or a
    decorator
  - typed parameters or properties have no type in the index though the tests
    are green
when_on_review:
  - the diff adds or changes a childForFieldName call or another read of a
    node's named field in a walker or chunking hook
  - the diff changes the version of a tree-sitter grammar package
  - the diff changes materializeTree or the node shape it produces
what:
  Test every new node read on the materialized tree the pipeline walks, and read
  by position when the grammar loses the field name there
tags: [language, tree_sitter, walker]
paths:
  - "src/core/domains/language/*/walker/**"
  - "src/core/domains/language/*/chunking/**"
  - "src/core/adapters/tree-sitter/**"
---

# Read a syntax node the way production does

The pipeline walks a plain-object copy made by `materializeTree`
(`src/core/adapters/tree-sitter/materialize.ts`). Most unit tests parse
natively. The two differ in one respect: a grammar may register one child under
two field names, and the copy keeps one.

1. Add a sample with the new construct to
   `tests/core/domains/language/materialization/`. `extraction-parity.test.ts`
   runs the production extraction on both trees and demands the same output.
2. If `childForFieldName("type")` is `null` on the copy, take the child by its
   position, such as the one after `:` in a parameter or after `->` in a
   signature.
3. A new loss reported by `field-loss-inventory.test.ts` after a grammar upgrade
   means: check the walkers that read this pair, then pin it.

In Swift a parameter's type child reports `name` on the copy. Typed parameters,
typed locals and all stored properties extracted to nothing on a real index
while every spec was green.

Do not go back to the native tree in production code: its accessors gave a
different number of calls from run to run, about 7% on one Ruby project (rdv7d).
