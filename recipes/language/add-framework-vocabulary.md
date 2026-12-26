---
when:
  - calls of a gem or a library macro are counted as unresolved
  - make the code graph understand methods that a framework generates
  - names of one framework affect projects that do not use it
  - teach the code graph the methods that a concern or decorator of a library
    defines
  - add missing methods or macros of a library that the code graph already
    supports
when_on_review:
  - the diff adds names of a library's methods, macros, decorators or types to
    code of a language
  - the diff adds or changes a framework vocabulary module, its activatedBy set
    or the list that registers it
  - the diff changes which framework names are active for a project, such as by
    its declared dependencies
what:
  Describe the framework as data in one vocabulary module gated by activatedBy
  and register it in the language's list; never add its names to a condition in
  a resolver
tags: [language, resolver, framework]
paths:
  - "src/core/domains/language/*/dsl/**"
  - "src/core/domains/language/*/vocabulary/**"
  - "src/core/domains/language/*/resolver/**"
  - "src/core/domains/language/kernel/framework-vocabulary.ts"
---

# Teaching a language a framework

One module per framework, one line in the registry, no edit in the resolver:

```ts
// src/core/domains/language/ruby/dsl/carrierwave.ts
export const CARRIERWAVE_VOCABULARY = defineFrameworkVocabulary(
  "carrierwave",
  /* entries, runtime builtins */
  { activatedBy: new Set(["carrierwave"]) },
);
```

1. State the generated methods and external names as entries of the module.
2. Name the dependency that activates it, exactly as the manifest spells it.
   Only the core and names nearly every project uses (`rails.ts`,
   `ruby-core.ts`) go without a gate.
3. Add the constant to the typed array of the language (`FRAMEWORKS` in Ruby).
4. Predicates fold over that array:
   `FRAMEWORKS.some((f) => f.hasExternalMember(name))`. No
   `A.has(x) || B.has(x)`.

An absent manifest and an empty one differ. With no manifest every vocabulary
stays on, since nothing is known; a manifest that lists nothing turns every
gated one off. Confusing them strips types from every small fixture.

An ungated name hides real misses in other projects: the call counts as external
and leaves the resolve rate, so nobody sees it.

Test both sides: with the dependency declared, and with a manifest that lacks
it. Ruby details: `.claude/rules/ruby-dsl.md`.
