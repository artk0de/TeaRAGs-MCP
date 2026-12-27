## Review: `feature` against `main`

**Not ready to merge.** There is 1 major and 5 minor findings. I posted nothing.

### Findings

**[major] The Bash code changed but its recorded version fingerprint did not**

**Now:** the change to how Bash environment variables are read leaves the old
fingerprint in place
(`tests/core/domains/language/capability/version-pins.json:19`):

```json
"digest": "sha256:d0d883811e887044dce5c6fc9873d5c0c56af2d657d9274bcc5425a0c1b1d119"
```

**Why it matters:** I recomputed it: the old value matches `main` but not this
branch (`70c8bfef…`), so the version-pin test should fail.

**Suggestion:** run `npm run pin:lang-versions`, first raising the Bash walker
version in `bash/capability.ts` if version 3 has already shipped in a release.

Rule: `recipes/language/bump-language-version.md`

**[minor] A loop's body can be mistaken for its word list**

**Now:** syntax nodes are compared by object identity
(`src/core/domains/language/bash/walker/passes/env-variable-reads.ts:85`):

```ts
const wordList = loop.namedChildren.filter((child) => child !== body);
```

**Why it matters:** on a natively parsed tree, which the tests also use, the
body may not be filtered out, so results can vary between runs; production's
copied tree is not affected.

**Suggestion:** use `isSameAstNode` from `contracts/types/ast.ts`.

Rule: `recipes/language/compare-syntax-nodes.md`

**[minor] The commit hook can commit a rule file built from unstaged edits**

**Now:** the hook rejects unstaged boundary declarations but not unstaged edits
to the rule template, then regenerates from the working tree
(`.husky/pre-commit:37`).

**Why it matters:** the committed rule file can then differ from what the
committed template produces.

**Suggestion:** include `rule-template.ts` in the unstaged and untracked check.

**[minor] The boundaries guide omits new ways the check can fail**

**Now:** the list of reasons for exit code 2
(`website/docs/usage/advanced/boundaries.md:152`) leaves out files missing from
the index, files held by sub-collections and unparsable changed files.

**Why it matters:** users who hit these, or the new ESLint 8.57 minimum, find no
explanation in the guide.

**Suggestion:** add those three reasons to the list and state the minimum
version in the ESLint section.

**[minor] New filtering logic sits in the graph facade**

**Now:** one method reads stored paths, filters them, applies layer ownership
and assigns sub-collections
(`src/core/api/internal/facades/graph-facade.ts:1007`).

**Why it matters:** facades here are meant to validate and delegate, and this
one is already large.

**Suggestion:** move the body into an operations class under `api/internal/ops/`
and delegate to it.

Rule: `recipes/api/add-facade-method.md`

**[minor] The new Go extraction is tested only on the native tree**

**Now:** its test parses with the native parser
(`tests/core/domains/language/go/walker/package-qualified-names.test.ts:10`),
while production walks a copied tree.

**Why it matters:** a field lost in the copy would leave Go import edges empty
while the tests still pass.

**Suggestion:** add a Go sample that runs on both trees, as
`kernel/env-variable-reads.test.ts` does.

Rule: `recipes/language/read-field-from-syntax-node.md`

### Observations

- The only commit is titled as a shell environment-variable fix. It also adds Go
  import edges and substantially changes `boundaries check`, so consider
  splitting or retitling it.
- `LayerFileMissingFromGraph` is declared twice, in `boundaries-check.ts:50` and
  `graph-facade.ts:431`.
- Some tests that usually change with these files did not, for example
  `run-global-map-registry.test.ts` and `review-edge-overlay.test.ts`.

### Naming

MISFIT

- none

COLLISION

- none

NEW_TERM

- `src/cli/commands/boundaries-check.ts:50` — `LayerFileMissingFromGraph` is a
  new term
- `src/core/api/internal/facades/graph-facade.ts:431` — the same new term,
  declared again
- `src/core/api/internal/ops/boundary-project-root.ts:16` — `start` is a new
  name for this kind of value
- `src/core/domains/ingest/operations/indexing.ts:119` — `file` holds an
  absolute path; `absolutePath` is the usual name
- `src/core/domains/language/bash/walker/passes/env-variable-reads.ts:81` —
  `loop` is a syntax node usually called `node`

conforming: 339; novel: 146

I dropped one suggested rename (`BoundariesExit` to an `…Args` name) because it
isn't an argument type.

### Project rules

| Rule                                                                                                                                                                          | Result                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `language/bump-language-version`                                                                                                                                              | violated: `version-pins.json:19`                          |
| `language/compare-syntax-nodes`                                                                                                                                               | violated: `env-variable-reads.ts:85`                      |
| `api/add-facade-method`                                                                                                                                                       | violated: `graph-facade.ts:1007`                          |
| `language/read-field-from-syntax-node`                                                                                                                                        | violated: `package-qualified-names.test.ts:10`            |
| `language/memoize-within-run`, `look-up-symbol-in-own-language`, `forward-resolver-method`, `recognize-test-code`, `key-record-by-source-identifier`                          | followed                                                  |
| `language/map-import-to-file`                                                                                                                                                 | not applicable: a Go import names a directory, not a file |
| `storage/write-file-atomically`, `ingest/admit-a-path`, `collections/collection-of-a-path`, `collections/address-physical-collection`, `explore/attribute-working-tree-files` | followed                                                  |
| `maintenance/suggest-reindex-command`, `processes/end-wait-at-deadline`, `processes/import-core-on-startup-path`                                                              | followed                                                  |
| `errors/throw-typed-error`, `cli/report-unmeasured-result`                                                                                                                    | followed                                                  |

The two testing rules (where test files go, real git repositories) matched, but
I did not judge them.

### Coverage limits

- **Tests were not run:** this checkout has no `node_modules`.
- **Scope:** about 45 source files changed and the symbol map is capped at 15,
  so I read the rest from the diff. I did not read the test diffs or the
  generated ESLint file line by line.
- **Callers:** I checked only three changed functions, so ripple effects are
  only partly assessed.
- **Similar code:** the search for twins failed, so I relied on which files
  usually change together.
- **New cycles or layer violations:** none found.
- **Index:** it is behind this branch's head, and the doc-reference list was cut
  short.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
