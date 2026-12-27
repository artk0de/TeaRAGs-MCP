---
when:
  - find the definition of a function or class by its bare name while resolving
    a call
  - a Ruby call is linked to a TypeScript function that happens to share its
    name
  - calls stop resolving only in repositories that mix several languages
  - link the use of a class or constant to its definition when no import names
    its file
  - resolve calls of a new language in repositories that also hold other
    languages
when_on_review:
  - the diff adds or changes a call of lookupByShortName or symbolTable.lookup
  - the diff adds or changes a short-name lookup helper of a language
  - the diff adds a lookup port to a kernel engine or passes one to it
  - the diff adds or changes an implementation of hasInProjectDefinition
what:
  Look a name up through the calling language's own filtered helper
  (lookupRubySymbolsByShortName and its siblings), never directly on the shared
  symbol table
triggers:
  - "symbolTable.lookupByShortName(call.member, {"
  - regex: 'symbolTable\.lookupByShortName\([\w.]+\)\.length'
check: "SymbolsByShortName("
tags: [language, call_graph, resolver]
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
