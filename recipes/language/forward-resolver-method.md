---
when:
  - give one language a call graph ability that other languages already have
  - resolver unit tests pass, but the real index does not change
  - file-level import edges are missing for one language only
  - add an optional capability to a call resolver that the graph pipeline should
    use
  - count library calls of one language as external instead of missed, as others
    do
when_on_review:
  - the diff adds or removes an optional method in the call resolver interface
    or in the resolver class of a language
  - the diff changes the resolver object that a language's index.ts builds
what:
  Forward every optional resolver method from the language facade in
  <lang>/index.ts, because the pipeline reads the facade and never the resolver
  class
tags: [language, call_graph, resolver]
paths:
  - "src/core/domains/language/*/index.ts"
  - "src/core/domains/language/*/resolver/**"
  - "src/core/contracts/types/language.ts"
---

# A resolver method counts only when the facade forwards it

`resolveFileEdges`, `hasInProjectDefinition`, `targetsUndecidable` and similar
methods are optional. When the facade does not have one, the runner silently
takes the default.

```ts
// src/core/domains/language/swift/index.ts
hasInProjectDefinition: (call: CallRef, ctx: CallContext): boolean =>
  callResolver.hasInProjectDefinition?.(call, ctx) ?? false,
```

1. Implement the method in `<lang>/resolver/<lang>-resolver.ts`.
2. Forward it in the `LanguageSymbolResolver` object of `<lang>/index.ts`.
3. Test through `LanguageFactory#create(lang).resolver`, not through the
   resolver class.
4. Update the derived set in `tests/navigator-enumerations.test.ts`; it lists
   which facades forward what and fails until the two agree.

JavaScript had `resolveFileEdges` in the resolver and not in the facade.
Production kept the default, which dropped every import with an explicit `.js`
extension, while the unit test on the bare resolver was green (x9qsh).

A new forwarded method changes the output of the language, so its walker version
moves too.
