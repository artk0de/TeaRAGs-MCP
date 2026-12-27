## Review of `feature` against `main`

**Verdict: nothing blocks the merge.** I found 0 major and 6 minor issues. All
of this comes from reading code: the checkout has no `node_modules`, so I ran no
tests or build.

### Minor

**[minor] A shell `for` loop compares syntax nodes by object identity**

**Now:** the loop body is left out of the word list only if both accesses return
the same object
(`src/core/domains/language/bash/walker/passes/env-variable-reads.ts:85`):

```ts
const wordList = loop.namedChildren.filter((child) => child !== body);
```

**Why it matters:** on a native parse tree the body can slip into the list, so
an ordinary loop variable is reported as an environment read, intermittently.

**Suggestion:** use `isSameAstNode(child, body)` from `contracts/types/ast.ts`.

Rule: `recipes/language/compare-syntax-nodes.md`

**[minor] Go file edges can go stale after an incremental run**

**Now:** an importer's edge now depends on which other file declares the name it
uses
(`src/core/domains/language/go/resolver/strategies/go-import-file-edges.ts:54`),
and I found nothing in the diff that revisits the importer when that declaration
moves.

**Why it matters:** if a function moves between files of a package, an unchanged
importer would keep pointing at the old file.

**Suggestion:** compare an incremental run after such a move with a fresh full
run, and re-resolve the affected importers if they differ.

Rule: `recipes/trajectory/codegraph/refresh-unchanged-callers.md`

**[minor] A facade method holds a whole pipeline**

**Now:** `listLayerFilesMissingFromGraph` reads the graph, filters files,
matches layers and routes collections inside the facade
(`src/core/api/internal/facades/graph-facade.ts:1007`).

**Why it matters:** the facade is already large, and this logic can only be
tested through it.

**Suggestion:** move the body to a class in `api/internal/ops/` and leave a
delegating call.

Rule: `recipes/api/add-facade-method.md`

**[minor] New syntax reads have no production-tree sample**

**Now:** the new Go pass and the Bash loop handling read named node fields
(`src/core/domains/language/go/walker/passes/package-qualified-names.ts:104`),
but the diff adds nothing under `tests/core/domains/language/materialization/`.

**Why it matters:** production walks a copied tree that can lose a field name,
so tests on the native tree can pass while indexing finds nothing.

**Suggestion:** add a Go qualified-name sample and a Bash loop sample to that
folder's parity test.

Rule: `recipes/language/read-field-from-syntax-node.md`

**[minor] The same interface is declared twice**

**Now:** `LayerFileMissingFromGraph` exists in both the command and the facade
(`src/cli/commands/boundaries-check.ts:50`,
`src/core/api/internal/facades/graph-facade.ts:431`).

**Why it matters:** a field added to one copy can be silently missing from the
other.

**Suggestion:** export the facade's type from `core/api/index.ts` and import it
in the command.

**[minor] The pre-commit hook can generate a rule from unstaged template code**

**Now:** the hook rejects unstaged changes to the boundary declarations, but not
to `rule-template.ts`, which also shapes the generated file
(`.husky/pre-commit:35`).

**Why it matters:** the commit can carry a generated rule that doesn't match its
committed template, which you would only learn from CI.

**Suggestion:** include `rule-template.ts` in the unstaged and untracked check.

### Naming

MISFIT

- src/cli/commands/boundaries.ts:203 — [minor] `BoundariesExit` lacks the ending
  its neighbours use for argument shapes; rename to `BoundariesExitArgs`, as in
  `CallArgs`
- src/core/domains/language/go/resolver/strategies/go-import-file-edges.ts:30 —
  [minor] `GoImportFileEdgeResolver` breaks the folder's naming; rename to
  `GoImportFileEdgeResolverStrategy`, as in
  `GoImportMatchSymbolResolutionStrategy`
- src/core/domains/language/go/resolver/strategies/go-package-files.ts:55 —
  [minor] `GoPackageFiles` breaks the folder's naming; rename to
  `GoPackageFilesStrategy`, as in `GoImportMatchSymbolResolutionStrategy`

NEW_TERM

- src/cli/commands/boundaries-check.ts:50 — `LayerFileMissingFromGraph` is a new
  term
- src/core/api/internal/facades/graph-facade.ts:431 —
  `LayerFileMissingFromGraph` is a new term
- src/core/api/internal/ops/boundary-project-root.ts:16 — `start` is new here;
  `realFile` is the usual word
- src/core/domains/ingest/operations/indexing.ts:119 — `file` is new for this
  value; `absolutePath` is the usual word
- src/core/domains/language/bash/walker/passes/env-variable-reads.ts:81 — `loop`
  is new for a syntax node; `node` is the usual word
- src/core/domains/language/go/resolver/strategies/go-package-files.ts:19 —
  `GoImportedPackage` is a new term
- src/core/domains/language/go/resolver/strategies/go-package-files.ts:56 —
  `filesOfTable` is a new term
- src/core/domains/language/go/resolver/strategies/go-package-files.ts:90 —
  `tableSize` is new; `size` is the usual word

conforming: 339; novel: 146

I would skip the last two renames under MISFIT. Neither class is a resolution
strategy, so moving them out of `strategies/` fits better than adding the
suffix.

### Project rules checked

- `RECIPE recipes/language/compare-syntax-nodes.md` → violated:
  `env-variable-reads.ts:85`
- `RECIPE recipes/trajectory/codegraph/refresh-unchanged-callers.md` → violated:
  `go-import-file-edges.ts:54` (by reading, not reproduced)
- `RECIPE recipes/api/add-facade-method.md` → violated: `graph-facade.ts:1007`
- `RECIPE recipes/language/read-field-from-syntax-node.md` → violated:
  `package-qualified-names.ts:104`
- `RECIPE recipes/language/memoize-within-run.md` → followed: the Go cache is
  keyed by run
- `RECIPE recipes/language/recognize-test-code.md` → followed: `isGoTestFile`
  lives in `test-files.ts`
- `RECIPE recipes/storage/write-file-atomically.md` → followed: generated files
  are now written atomically
- `RECIPE recipes/errors/throw-typed-error.md` → followed: both new errors are
  typed
- `RECIPE recipes/language/map-import-to-file.md` → not applicable: a Go import
  names a package, not one file

I did not check all the project rules that may apply to these files, so don't
read this as "all other rules followed".

### Observations

- **Commit message:** it describes only the shell fix, but the commit also
  changes `boundaries check`, adds Go file edges and replaces the hand-written
  ESLint layer rules. Consider splitting it, or at least using a `feat` message
  that names these.
- **Missing `Why:` line:** `resolution-runner.ts` is on the project's
  single-owner list, which asks for a `Why:` line, and the commit has no body.
- **Language versions:** the Bash and Go walker output changes without a version
  bump. That is fine only if Bash 3 and Go 7 have not been released, which I
  couldn't confirm.

### Coverage limits

- **Files:** the branch changes 71 files. I asked for symbol history on 15; the
  answer covered 9, had no symbols for `rule-template.ts`, and left out the four
  Go files and `project-eslint.ts`. I read the source and config diffs directly,
  not all the test or rule-file diffs.
- **Callers:** I traced only two changed functions, so impact on other callers
  is not fully assessed.
- **Cycles:** none found in the Go, CLI command and API ops folders I checked.
- **Docs:** no broken references were introduced. Most of the long list of doc
  mentions was cut off and not checked.
- **Index:** it comes from another checkout and lags this one, and I did not
  reindex. Its status suggests
  `tea-rags index-codebase --project tea-rags --force` for that checkout; I did
  not run it.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
