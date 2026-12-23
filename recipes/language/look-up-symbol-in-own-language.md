---
when:
  - find the definition of a function or class by its bare name while resolving
    a call
  - a Ruby call is linked to a TypeScript function that happens to share its
    name
  - calls stop resolving only in repositories that mix several languages
  - fall back to searching by short name when a constant is not found
  - in a polyglot repo a Python call is linked to a JavaScript function
what:
  Look a name up through the calling language's own filtered helper
  (lookupRubySymbolsByShortName and its siblings), never directly on the shared
  symbol table
triggers:
  - "symbolTable.lookupByShortName(call.member, {"
  - "symbolTable.lookupByShortName(call.member).length"
  - "symbolTable.lookupByShortName(member).length"
  - "symbolTable.lookupByShortName(name).length"
check: "SymbolsByShortName("
tags: [language, call_graph, resolver]
strength: must
paths:
  - "src/core/domains/language/**"
---

# Look a symbol up in the caller's language

One symbol table holds every language of the repository, and a definition has no
language field. Filter by file extension in one helper per language:

```ts
// src/core/domains/language/ruby/resolver/strategies/short-name-lookup.ts
return ctx.symbolTable
  .lookupByShortName(
    name,
    symbolLookupOptionsFor(RUBY_SYMBOL_KIND_ROLES, options),
  )
  .filter((def) => isRubyPath(def.relPath));
```

1. Use the helper of your language. TypeScript and JavaScript share
   `lookupEcmascriptSymbolsByShortName` from
   `kernel/ecmascript-symbol-lookup.ts`, because they resolve into each other.
2. No helper yet: write one of this shape, do not filter at each call site.
3. Pass the role of the looked-up part (callee, receiver), so that a constant is
   not taken for a method.
4. The fully qualified `symbolTable.lookup(id)` needs the same care: Ruby and
   TypeScript both spell `Report#render`.
5. A kernel engine takes the lookup as a port and does not pick a language.

Two failures come from a bare lookup. A foreign definition wins, or it makes a
unique name look ambiguous and the right edge is dropped. Ruby had 11 such sites
(kumq2); the TypeScript and JavaScript resolvers and the fan-out limit had the
same defect later (t5cji).

Filtering the resolver does not filter the miss count: answer
`hasInProjectDefinition` in your language too, or the namesake is still charged
as a miss.

Verify with a resolver test whose symbol table also holds a namesake from
another language.
