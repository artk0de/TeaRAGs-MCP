---
paths:
  - "src/core/domains/language/kernel/resolver-chain.ts"
  - "src/core/domains/language/kernel/external-classifier.ts"
  - "src/core/domains/language/kernel/cone-dispatch.ts"
  - "src/core/domains/language/*/resolver/**"
  - "src/core/domains/language/*/dsl/**"
  - "src/core/domains/language/shared/**"
  - "src/core/contracts/types/language.ts"
  - "tests/core/domains/language/*/resolver/**"
---

# Call Resolver Architecture — How to Write One

Per-language call resolver implements `CallResolver` contract
(`contracts/types/codegraph.ts`) + mirror `LanguageSymbolResolver`
(`contracts/types/language.ts`). Both = the per-language seam. Decompose
responsibilities BEHIND facade — never grow god-class, never change contract to
decompose.

## 1. The facade is thin; responsibilities are engines + injected collaborators

Each `CallResolver` method delegates to generic engine in
`domains/language/kernel/` parameterised by small per-language interface in
`contracts/types/language.ts`:

- resolution chain → `resolveViaChain(SymbolResolutionStrategy[])`
- dispatch fan-out → `resolveDispatchViaComponents(DispatchResolverComponent[])`
  and `ConeDispatchResolver(ConeTypeLocator)`
- external classification → `ExternalCallClassifier(ExternalVocabulary)`

Engine owns language-NEUTRAL structure (chain precedence, first-non-empty
fan-out, null-vs-qualified receiver branch). Injected interface owns language
primitives. This = cone-dispatch precedent — copy it for any new responsibility.
Engines live in `domains/language/kernel/`; injected interfaces live beside
`ConeTypeLocator` in `contracts/types/language.ts`.

## 2. No inline disjunction over data constants

Classifier predicate must fold over typed registry of polymorphic sources:

```ts
isExternalBareCall(m) = FRAMEWORKS.some((f) => f.hasExternalMember(m));
```

NOT `A.has(m) || m in B || C.has(m)`. External vocabulary = facet of each
framework module (`RubyFrameworkVocabulary`: `entries` + `runtimeBuiltins` +
`hasExternalMember`, built by `defineFrameworkVocabulary`). Add framework = one
module file + one line in `FRAMEWORKS` array → zero resolver/predicate edits.

Every per-language short-name lookup must go through that language's filtered
helper (`lookupPythonSymbolsByShortName`, `lookupRubySymbolsByShortName`), never
`symbolTable.lookupByShortName` directly — the table is one polyglot index with
no `language` field, so a bare lookup lets a foreign namesake be picked or trip
a cardinality gate. The fully-qualified `symbolTable.lookup(fq)` is no safer:
Ruby spells `Report#render` exactly as TypeScript does. TypeScript and
JavaScript are one FAMILY — they resolve into each other (`allowJs`, `.d.ts`) —
and share `lookupEcmascriptSymbolsByShortName` / `lookupEcmascriptSymbols`
(`kernel/ecmascript-symbol-lookup.ts`) for both. A kernel engine that looks
symbols up takes the caller's lookup as a port (`reexportOriginFile`), and a
resolver answers the miss classifier's `noInProjectDef` question through
`hasInProjectDefinition` in its own language.

## 3. Registry is a typed array, not self-registration

ESM class declaration registers nothing; self-registration needs instantiation
plus central side-effect import barrel — equivalent edit-cost to array but
untyped, stateful, import-order-sensitive. Use typed array — it is house style
(`composeEntries`, factory-not-container rule in `domains-language.md`).

## 4. Refactoring discipline

Extracting responsibility into engine = RELOCATION: behaviour byte-identical,
resolve metric (`byReceiverKind` / `resolveSuccessRate`) must not move, existing
business-logic tests stay green untouched (move OK, rewrite NO). New engines =
new entities → get new red-green unit tests.

## Reference implementation

Ruby = pilot: `resolveDispatchViaComponents` + `ExternalCallClassifier` /
`ExternalVocabulary` + `RubyFrameworkVocabulary` / `FRAMEWORKS` /
`isExternalBareCall` + `RubyExternalVocabulary`. TypeScript (`ts-resolver.ts`,
same `CallResolver` shape, external check `TSCallResolver#targetsExternalImport`
not yet behind an `ExternalVocabulary`) = next migrator.
