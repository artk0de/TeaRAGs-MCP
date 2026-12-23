---
when:
  - check whether a child node is the one already found through a field
  - skip a certain node while walking its parent's children
  - an extraction test fails once in many runs with no code change
  - skip syntax nodes already visited while traversing or climbing the parse
    tree
  - a check for whether this child is the function body is never true
what:
  Compare syntax nodes with isSameAstNode; never with ===, includes or a Set of
  nodes
tags: [language, tree_sitter, walker]
strength: must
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
