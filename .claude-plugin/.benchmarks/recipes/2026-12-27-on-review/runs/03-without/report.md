Writing up the review now: the main finding is that the new method is never
wired into the Kotlin language provider.

## Review: `feature` against `main` (one commit, 47fa73b)

**Verdict: not ready to merge.** The feature has no effect during indexing.
There are 2 major and 1 minor findings.

### Major

**1. `src/core/domains/language/kotlin/index.ts:45`: the new check is never
called**

The provider's `resolver` object forwards `resolve`, `resolveDispatch`,
`hasInProjectDefinition` and `resolveFileEdges`, but not
`targetsExternalImport`. The indexer asks that object
(`resolution-runner.ts:1536`), so Kotlin library calls are still counted as
misses, and the new tests pass only because they call `KotlinCallResolver`
directly.

Forward it as `java/index.ts` does, add a test that goes through
`new KotlinLanguage().resolver`, and add `"kotlin"` to the
`targetsExternalImport` list at `tests/navigator-enumerations.test.ts:55`.

🤖 tea-rags mr-review agent

**2. `src/core/domains/language/kotlin/capability.ts:36`: resolver version and
pin not updated**

Once wired, this changes Kotlin's resolution statistics, but `walker` stays at
2, so existing indexes won't be flagged for recompute. The resolver sources also
changed while `version-pins.json` did not, which the version-pin test is
designed to reject.

Bump `walker` to 3, note the reason in the comment above it, and run
`npm run pin:lang-versions` in the same commit.

🤖 tea-rags mr-review agent

### Minor

**3. `src/core/domains/language/kotlin/resolver/kotlin-external-import.ts:36`:
some project imports will count as library calls**

"The project declares nothing of that name" is checked against the symbol table,
but the Kotlin walker names only classes, objects, companions and functions
(`walker/name-of.ts`). An imported project `typealias` or top-level `val`
therefore looks external, so a real miss on it would drop out of the success
rate once finding 1 is fixed.

Either have the check recognise imports from packages the project itself
declares, or record those declarations, and add a test with an imported project
`typealias`.

🤖 tea-rags mr-review agent

### What was not checked

- **Tests were not run.** `vitest` isn't installed in this checkout. The test
  failure in finding 2 comes from reading the pin test's rules and the diff.
- **Naming, incomplete changes, cohesion, architecture, dependency norms and doc
  references:** not assessed, because this checkout has no code graph.
- **Callers:** the new method isn't in the index's call graph, so I found how it
  is called by text search.
- **Import cycles:** none reported for the Kotlin directory, but the index
  doesn't include the new file. Its imports, as read, don't point back to the
  resolver.
- **Similar-code search and neighbour style comparison:** not run.
- **Project recipes:** none were triggered by this change.

Nothing was posted or edited.

🤖 tea-rags mr-review agent
