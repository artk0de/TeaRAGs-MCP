---
when:
  - handle a syntax node by its role in the parent, such as receiver, condition
    or body
  - collect the uses of a name from source code without counting its own
    declaration
  - an extraction test fails once in many runs with no code change
  - tell the parts of one statement apart, such as the assigned name from the
    value
  - a declared name turns up among the used ones although it should be left out
when_on_review:
  - the diff adds or changes a comparison of two syntax nodes, such as a child
    with the result of childForFieldName
  - the diff adds a membership test over syntax nodes or a collection of visited
    nodes
what:
  Compare syntax nodes with isSameAstNode; never with ===, includes or a Set of
  nodes
tags: [language, tree_sitter, walker]
paths:
  - "src/core/domains/language/**"
  - "src/core/domains/ingest/pipeline/chunker/**"
---

# Are these two the same syntax node

```ts
// src/core/domains/language/python/walker/walker.ts
import { isSameAstNode } from "../../../contracts/types/ast.js";

if (isSameAstNode(child, moduleField) || child.type === "import_prefix")
  continue;
```

A native tree-sitter tree may build a new wrapper object at each access. Whether
`===` holds then depends on garbage collection. `isSameAstNode` compares the
byte range and the type, and it accepts `null` on either side.

Production walks a materialized copy, where identity happens to hold. So the
defect does not show there; it showed as a parity test that failed about once in
15 runs for Ruby and Python bare calls (3hyjt).

For a set of visited nodes, key it by `startIndex`, `endIndex` and `type`.
