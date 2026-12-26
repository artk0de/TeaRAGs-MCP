---
when:
  - tell an instance method from a static one in the syntax tree
  - support methods of a new programming language
  - a method shows up under two different identifiers in search and in the call
    graph
  - treat one more form of declaration as a static method, such as a companion
    object member
  - a static method is listed as Foo#bar, as if it were an instance method
when_on_review:
  - the diff adds or changes a check for a static keyword, a class-method
    decorator, a singleton or a companion object
  - the diff adds or changes a methodKind value or the separator between a class
    and its method in a symbol id
  - the diff adds method declarations of a language or a new method node type to
    the chunker or the walker
what:
  Decide instance or class level with classifyMethod from
  primitives/ids/symbolid; the chunker and the walker both read it
tags: [symbol_id, language]
paths:
  - "src/core/domains/language/**"
  - "src/core/domains/ingest/pipeline/chunker/**"
---

# Instance or class method

1. Add the language's case to `classifyMethod` in
   `src/core/primitives/ids/symbolid/classify.ts`.
2. Return its answer as `methodKind` from `<lang>/walker/name-of.ts`.
3. Do not test for a `static` keyword or a decorator anywhere else.

`Class#method` is an instance method, `Class.method` a class-level one. The
chunker writes the id into the search index, the walker into the call graph. If
they decide separately, the same method gets two ids and `get_callers` finds
nothing for the one copied from a search answer.

Convention: `.claude/rules/symbolid-convention.md`.
