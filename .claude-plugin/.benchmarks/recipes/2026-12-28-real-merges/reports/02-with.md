## Review of `feature` against `main`

**Verdict: not ready to merge.** There is 1 major and 5 minor findings, all from
reading the code. I ran no tests or lint, since this checkout has no
`node_modules`.

The search index differs from this checkout (linked checkout, not reindexed), so
I took the code under review from the diff and the working tree.

### Major

**[major] Existing graph databases keep the old snapshot column, so doc
snapshots stop working**

**Now:** migration 075 is already on `main` and was edited in place, but a
database that has recorded it never runs it again and keeps `lines`, while the
new code asks for `lines_json`
(`src/core/domains/maintenance/migration/database/migrations/075-cg-doc-target-snapshots.ts:21`):

```ts
  lines_json VARCHAR NOT NULL
```

**Why it matters:** on any database a `main` build has opened, reading and
writing doc snapshots will fail on a missing column, including the diffs in doc
drift review; tests on fresh databases stay green.

**Suggestion:** restore 075 (`.ts` and `.sql`), add a `077-…` migration that
moves the table to `lines_json` and keeps its rows, register it in
`DATABASE_MIGRATIONS`, and test the upgrade from the old 075 shape.

Rule: `recipes/maintenance/migration/database/correct-released-migration.md`

### Minor

**[minor] `boundaries check` exits 0 when changed files were not judged**

**Now:** with a stale or degraded index the command prints a notice, but the
exit code ignores it (`src/cli/commands/boundaries-check.ts:108`):

```ts
return hasViolation || linters.some(({ state }) => state !== "inSync") ? 1 : 0;
```

**Why it matters:** a script reads success although a new forbidden import in a
changed file was never checked.

**Suggestion:** have `boundaryCheckExitCode` return 2 when `code.treeNotice` is
set, and cover it in `tests/cli/commands/boundaries.test.ts`.

**[minor] A mistyped path or a subdirectory passes the check**

**Now:** the path is used as the project root without checking it, so
`boundaries check src` finds no declaration, says nothing is declared and exits
0 (`src/cli/commands/boundaries.ts:174`):

```ts
? canonicalRoot(path ?? process.cwd())
```

**Why it matters:** a CI step run from the wrong directory stays green while
checking nothing.

**Suggestion:** in `exitWith`, reject a path that does not exist, and either
search upward for `.tea-rags/boundaries.yml` or fail `check` when the given
directory is not a project root.

**[minor] The commit hook can render from an unstaged rule template**

**Now:** the hook refuses unstaged declaration files, but not unstaged edits to
`rule-template.ts`, which the sync also reads from the working tree
(`.husky/pre-commit:39`):

```sh
} | grep -E "$DECLARATION_FILE" || true
```

**Why it matters:** the commit can carry a generated rule that does not match
its committed template, which the CI check would then reject.

**Suggestion:** include the template path in the unstaged and untracked filter,
and add that case to `tests/hooks/pre-commit.test.sh`.

**[minor] The "not indexed" hint can index the wrong directory**

**Now:** the suggested command names no project or path, even when `check` was
given one (`src/cli/commands/boundaries-check.ts:58`):

```ts
remedy: `Run \`tea-rags index-codebase\` first; ${CHECK_LINTERS_ONLY}`,
```

**Why it matters:** run as printed, it indexes the current directory.

**Suggestion:** build `NOT_INDEXED` from `root` and put that path in the
command.

Rule: `recipes/maintenance/suggest-reindex-command.md`

**[minor] The new graph read pipeline sits on the facade**

**Now:** `GraphFacade` gains a private async step that assembles the production
graph for the two new methods
(`src/core/api/internal/facades/graph-facade.ts:952`).

**Why it matters:** this grows an already large and often-changed class,
although other private read helpers already live there.

**Suggestion:** move `readProductionGraph` and the two reads into an Ops class
under `api/internal/ops/`, and let the facade delegate.

Rule: `recipes/api/add-facade-method.md`

### Project recipes

```
RECIPE recipes/maintenance/migration/database/correct-released-migration.md → violated: 075-cg-doc-target-snapshots.ts:21
RECIPE recipes/maintenance/migration/database/add-graph-table-migration.md → followed: the .ts and .sql twins agree and 075 is registered (the in-place edit is covered above)
RECIPE recipes/storage/change-stored-format.md → violated: 075-cg-doc-target-snapshots.ts:21 (same finding)
RECIPE recipes/api/add-facade-method.md → violated: graph-facade.ts:952
RECIPE recipes/adapters/duckdb/group-writes-in-transaction.md → followed: the insert still runs inside the caller's transaction
RECIPE recipes/maintenance/suggest-reindex-command.md → violated: boundaries-check.ts:58
RECIPE recipes/cli/report-unmeasured-result.md → followed: JSON always carries the code state; the exit code gap is a separate finding
RECIPE recipes/collections/collection-of-a-path.md → followed: resolveBaseIndexEntry
RECIPE recipes/config/apply-project-settings.md → followed: resolveProjectEnv in "rebuild" mode, as `call` does
RECIPE recipes/errors/throw-typed-error.md → followed: the new errors extend InputValidationError
RECIPE recipes/testing/place-test-files-on-disk.md → followed: the lint guard uses virtual paths (other new test files not opened)
RECIPE recipes/testing/test-with-real-git-repository.md → not applicable: the new git cases are in a shell test
RECIPE recipes/trajectory/exclude-tests-from-query.md → followed: readProductionArchitectureGraph
RECIPE recipes/processes/keep-event-loop-free.md → not applicable: a one-shot CLI process
RECIPE recipes/trajectory/codegraph/classify-component-by-measurement.md → not applicable: counts edges, assigns no role
```

### Naming

MISFIT

- src/cli/commands/boundaries-check.ts:36 — [minor] `BoundaryCheck` lacks the
  usual ending for this directory; harder to find by convention; fix =
  `BoundaryCheckArgs`, as in `CallArgs`
- src/cli/commands/boundaries-format.ts:7 — [minor]
  `UNASSIGNED_DIRECTORIES_SHOWN` lacks the usual ending for this directory;
  harder to find by convention; fix = `UNASSIGNED_DIRECTORIES_SHOWN_COMMAND`, as
  in `callCommand`
- src/core/api/internal/ops/boundary-draft-yml.ts:17 — [minor] `document` holds
  a `Document` that is elsewhere called `doc`; two names for one thing; fix =
  `doc`, as in `CollectionsYamlEditor#add`

COLLISION

- src/cli/commands/boundaries-check.ts:9 — [minor] `DeclaredBoundaryViolation`
  is already declared in
  `src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/declared-boundaries.ts`

NEW_TERM

- src/cli/commands/boundaries-check.ts:7 — `JudgedBoundaries` is new wording
- src/core/api/internal/ops/boundary-linter-ops.ts:56 — `BoundaryLinterSync` is
  new wording; an alternative is "synchronizer"
- src/core/api/internal/ops/boundary-linter-ops.ts:201 — `supported` is new
  wording
- src/core/api/internal/ops/boundary-linter-ops.ts:284 — `fromDirectory` is new
  wording
- src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/boundary-permission-uses.ts:6
  — `BoundaryPermissionUse` is new wording; an alternative is "usage"

conforming: 270; novel: 113

I would not apply the first two renames: the result type is not a set of
arguments, and the constant is not a command. The collision is worth fixing.

### Observations

- The hook re-renders only when the declarations, the generated folder or
  `rule-template.ts` are staged. A change to other rendering code is caught by
  the CI check instead.
- The code that opens the real index for the CLI (`openBoundaryGraph`) has no
  direct test; the CLI tests substitute it.

### What was checked

- **No new problems found:** import cycles in the touched source directories,
  dependency norms (none could be judged, 33 new imports), and broken doc
  references.
- **Architecture:** two new dependency findings are structural, the lowest tier.
  They are `boundary-linter-ops.ts` leaning on the less stable linter adapters,
  and `bootstrap` doing the same with the llama-server adapter. I did not run
  the separate per-finding classification, so treat them as unassessed.
- **Callers:** I traced only the changed snapshot read, which reaches the doc
  drift code.
- **Not verified:** that the committed generated ESLint rule matches what the
  template renders, and whether migration 075 also shipped in a published
  package.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
