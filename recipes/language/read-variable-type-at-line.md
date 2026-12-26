---
when:
  - find out which class a local variable holds at the place of a call
  - a variable is assigned twice and calls after the second assignment go to the
    wrong class
  - a block variable leaks its type to code after the block
  - use the declared class of a local variable to pick a call target
  - recognize one more way a local variable gets its type, such as a loop or a
    pattern
when_on_review:
  - the diff adds or changes a read of localBindings in a resolver or strategy
  - the diff adds or changes a binding that a walker records for a local
    variable, its line or scopeEndLine included
what:
  Read a variable's type with resolveLocalBindingType and the line of the call;
  never take the first or last entry of localBindings yourself
triggers:
  - "localBindings?.["
check: "resolveLocalBinding"
tags: [language, call_graph, types]
paths:
  - "src/core/domains/language/**"
---

# The type of a variable at a line

`localBindings` maps a name to a list of bindings, one per assignment. The right
one depends on where the call stands:

```ts
// src/core/domains/language/typescript/resolver/strategies/ts-local-receiver.ts
const boundType = resolveLocalBindingType(
  ctx.localBindings,
  receiver,
  call.startLine,
);
```

1. Import `resolveLocalBindingType`, or `resolveLocalBinding` when you need the
   whole binding (class or instance, structured type), from
   `src/core/contracts/types/codegraph-local-binding.ts`.
2. Pass the column as well when the language has conditions written after the
   statement (`x = find(x) if x.ready?`): the condition runs before the
   assignment.
3. In a walker, record the line of the assignment, and `scopeEndLine` for a name
   that dies with its block. The helper skips a binding past its scope.
4. Go reads through `go/local-scope.ts`, which adds Go's rule that a name is
   visible only after its declaring statement.

Indexing the record directly types every call by one assignment. The call graph
then shows a confident edge to a class the variable no longer holds.

Verify with a fixture that assigns two classes to one name and calls a method
after each.
