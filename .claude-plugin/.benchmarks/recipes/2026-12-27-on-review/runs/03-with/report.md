## Review: `feature` against `main` (1 commit, 3 files)

**Don't merge yet.** The new classification never runs outside its own tests,
and the version pin no longer matches the Kotlin sources.

### Major

**1. [major] The new method is never called in a real index run**

**Now:** `src/core/domains/language/kotlin/resolver/kotlin-resolver.ts:71` adds
`targetsExternalImport`, but the object built in the `KotlinLanguage`
constructor (`src/core/domains/language/kotlin/index.ts`) forwards only these:

```ts
(resolve, resolveDispatch, hasInProjectDefinition, resolveFileEdges); // names only, abridged
```

**Why it matters:** indexing uses that object, not the resolver class, so Kotlin
library calls are still counted as misses.

**Suggestion:** forward `targetsExternalImport` there, add `"kotlin"` to that
entry in `tests/navigator-enumerations.test.ts`, and test through the object
`KotlinLanguage` exposes.

**2. [major] The Kotlin version pin is stale**

**Now:** `tests/core/domains/language/capability/version-pins.json` still holds
the digest of `main`'s Kotlin sources (`1b006e0c…`), while this branch's sources
hash to `67859585…`.

**Why it matters:** the version pin test should fail, and existing indexes won't
be told to recompute once the method is wired in.

**Suggestion:** bump `versions.walker` to 3 in `kotlin/capability.ts` if this
version hasn't shipped since the last bump, then run `npm run pin:lang-versions`
in the same commit.

**3. [major] Project extension functions on library types would be counted as
library calls**

**Now:**
`src/core/domains/language/kotlin/resolver/kotlin-external-import.ts:36` looks
only for the imported type, never for the called member:

```ts
return imported && lookupKotlinSymbolsByShortName(ctx, name).length === 0;
```

**Why it matters:** with `fun HttpClient.fetchUser()` in the project,
`client.fetchUser()` would drop out of the success rate although it is a real
miss. This takes effect as soon as finding 1 is fixed.

**Suggestion:** for calls with a receiver, don't answer "library" when the
project declares a function named `call.member` that could be such an extension.
If extensions can't be told apart from other methods, keep the call as a miss,
and add this case as a test.

### Minor

**4. [minor] Project type aliases and top-level properties look like library
names**

**Now:** the same line treats "no symbol with this name" as "not in the
project", but `kotlin/walker/name-of.ts` records only classes, objects,
companions and functions.

**Why it matters:** a call through an imported project `typealias` or top-level
`val` would be counted as a library call.

**Suggestion:** also require that the import's package isn't one the project
declares files in, or record these declarations in the walker. Add a test for
each.

### Project rules

- `RECIPE recipes/language/forward-resolver-method.md → violated: kotlin/index.ts`
  (finding 1)
- `RECIPE recipes/language/bump-language-version.md → violated: version-pins.json`
  (finding 2)
- `RECIPE recipes/language/look-up-symbol-in-own-language.md → followed: kotlin-external-import.ts:36 uses the Kotlin lookup helper`

### Naming

Not assessed: this checkout has no code graph, so there are no naming verdicts.

### What was and wasn't checked

- **Tests not run:** there is no `node_modules` here. For finding 2, I
  recomputed the digests directly from git.
- **Also not assessed:** incomplete changes, cohesion, architecture, dependency
  norms and stale docs, for the same missing-graph reason.
- **Cycles:** the search of the indexed Kotlin code found none, but that index
  doesn't include the new file.
- **Docs:** one documentation search turned up nothing that contradicts the
  change.
- **Index:** I didn't reindex, and nothing was posted.
