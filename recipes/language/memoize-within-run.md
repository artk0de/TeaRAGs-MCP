---
when:
  - the same class hierarchy or name is computed again for thousands of calls
  - add a cache to a resolver
  - the second index run in one process gives answers from the first
  - give call resolution a project-wide list, such as all subclasses, built only
    once
  - second index in one server process links calls to a class deleted in between
when_on_review:
  - the diff adds or changes a Map, WeakMap or memo field that outlives one call
    in a resolver, a strategy or the language kernel
  - the diff changes the key or the lifetime of a resolver cache
what:
  Hold resolver caches in a RunScopedMemo keyed by ctx.runScope, never in a
  WeakMap keyed by the symbol table or a run map
triggers:
  - "WeakMap<GlobalSymbolTable"
  - "WeakMap<object"
  - "WeakMap<Readonly<Record<string"
check: "RunScopedMemo"
tags: [language, cache, resolver]
paths:
  - "src/core/domains/language/**"
---

# A cache inside a resolver

A resolver outlives a run: the factory keeps it, and the symbol table is pooled
as well. A cache keyed by either serves run N's answers in run N+1.

```ts
// src/core/domains/language/python/resolver/strategies/python-naming-convention.ts
private readonly descendantsOf = new RunScopedMemo<object, ReadonlySet<string>>();

const known = this.descendantsOf.get(ctx.runScope, key);
if (known !== undefined) return known;
this.descendantsOf.set(ctx.runScope, key, computed);
```

1. Import the class from `src/core/domains/language/kernel/run-scoped-memo.ts`.
2. The inner key says what the answer was read from: the table or the ancestor
   map.
3. The identity of a run map is not a run boundary. These maps are filled in
   place while files are absorbed.
4. An answer computed while the first pass still fills the table must not be
   kept for later. Stamp it with the table's size, as `AncestorLinearizerCache`
   in `kernel/ancestor-walk.ts` does.

`tests/core/domains/language/run-scoped-cache-keys.test.ts` fails on a map keyed
by a table or a bare object. The fix is this class, not an exception in the
guard.
