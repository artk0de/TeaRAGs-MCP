## Review of `feature` against `main`

**Verdict: don't merge yet.** There is 1 major and 5 minor findings. The major
one breaks existing graph databases. I didn't run any tests.

### Major

**[major] Existing databases keep the old snapshot table, so reading and writing
doc snapshots fails**

**Now:** migration 075 was edited in place to rename `lines` to `lines_json`
(`src/core/domains/maintenance/migration/database/migrations/075-cg-doc-target-snapshots.ts:21`):

```sql
  hash       VARCHAR PRIMARY KEY,
  lines_json VARCHAR NOT NULL
```

**Why it matters:** applied migrations are skipped by file name (`runner.ts`),
so a database that already ran 075 has no `lines_json` column for the new
queries in `doc-reference-store.ts`.

**Suggestion:** restore 075, add a new migration that converts the table and
keeps its rows, and test it on a database that already has the old layout.

Rule: `recipes/maintenance/migration/database/correct-released-migration.md`

### Minor

**[minor] The boundary check can pass without having judged the changed code**

**Now:** the exit code ignores skipped languages, a judged count of zero and the
"files changed since the last index run" notice
(`src/cli/commands/boundaries-check.ts:103`).

**Why it matters:** a script that relies on exit code 0 accepts code nobody
checked.

**Suggestion:** have `boundaryCheckExitCode` return 2 when changed files or all
imports went unjudged.

**[minor] A mistyped path or a subdirectory passes the check**

**Now:** the given path or current directory is taken as the project root, and
with no declaration there the command exits 0
(`src/cli/commands/boundaries.ts:174`):

```ts
        ? canonicalRoot(path ?? process.cwd())
```

**Why it matters:** a CI step run from the wrong directory stays green.

**Suggestion:** in `exitWith`, reject a path that doesn't exist, and look upward
for `.tea-rags/boundaries.yml` when no path is given.

**[minor] The real index wiring of the new command has no test**

**Now:** the command tests substitute a fake graph, and I found no test calling
`GraphFacade#countBoundaryPermissionUses` or `openBoundaryGraph`
(`src/core/api/internal/facades/graph-facade.ts:952`).

**Why it matters:** a mistake in addressing or reading the graph would pass the
suite.

**Suggestion:** add cases for the two facade methods beside
`tests/core/api/internal/facades/graph-facade-declared-boundaries.test.ts`.

**[minor] A new pipeline step lives on the facade**

**Now:** `GraphFacade` gained a private method that gathers lookups, opens the
graph and reads it (`src/core/api/internal/facades/graph-facade.ts:952`).

**Why it matters:** it adds logic to a class that should only validate and
delegate.

**Suggestion:** move the production-graph read into an Ops class under
`api/internal/ops/` and delegate to it.

Rule: `recipes/api/add-facade-method.md`

**[minor] Unstaged template edits can end up in the committed rule**

**Now:** the hook rejects unstaged or untracked declaration files, but not
unstaged edits to the rule template it renders from (`.husky/pre-commit:35`).

**Why it matters:** the commit can carry a generated rule that doesn't match its
committed template, which only CI would catch.

**Suggestion:** include `rule-template.ts` in the unstaged-changes filter.

### Naming

MISFIT

- `src/core/api/internal/ops/boundary-draft-yml.ts:17` — [minor] The YAML
  document local is named `document`; it reads unlike its counterpart; rename to
  `doc`, as in `CollectionsYamlEditor#add` COLLISION
- `src/cli/commands/boundaries-check.ts:9` — [minor] `DeclaredBoundaryViolation`
  already names a type in
  `src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/declared-boundaries.ts`
  NEW_TERM
- `src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/boundary-permission-uses.ts:6`
  — `BoundaryPermissionUse` introduces "use" where the project also says
  "usage"; rename only if they mean the same thing

conforming: 270; novel: 113

### Project rules checked

- `RECIPE correct-released-migration → violated:`
  `075-cg-doc-target-snapshots.ts:21`
- `RECIPE add-facade-method → violated:` `graph-facade.ts:952`
- `RECIPE add-graph-table-migration → followed:` the migration is a `.ts` string
  with a matching `.sql` file (I didn't run the generator)
- `RECIPE group-writes-in-transaction → followed:` the changed insert still runs
  inside the caller's transaction
- `RECIPE index-graph-table → followed:` no index added
- `RECIPE build-derived-graph-table → not applicable:` no new table

### Observations

- **Commit message:** the single commit is titled `perf(duckdb)` but also adds
  the whole `tea-rags boundaries` command. A release from it would likely miss
  the feature, and `duckdb` isn't a listed scope. Consider splitting it.
- **Draft overwrite:** `boundaries import --force` follows a symlink inside the
  project. A draft linked to `boundaries.yml` would overwrite it.
- **JSON output:** `check --json` with an unknown project alias prints no JSON.
- **User docs:** I found none for the new command outside `docs/superpowers/`.
- **Existing dependency direction:** `boundary-linter-ops.ts` importing the
  linter adapters is flagged, but it predates this branch. No fix asked.
- **Existing deep import:** `unmatched-files.test.ts` could import
  `ESLINT_BOUNDARIES_FILE` from `adapters/boundary-linters/index.ts`, after
  exporting it there, instead of from `eslint/render.ts`.
- **One flag I'm not asking you to fix:** the architecture scan reported a new
  `bootstrap` → `llama-server` dependency. That import's file is identical to
  `main`, so it isn't from this branch.

### Limits

- **Index mismatch:** the search index belongs to another checkout, with 141
  files changed and 54 deleted relative to this one. Caller, co-change and
  naming results may be off. The scans also reported a base commit (`2fdb007`)
  that isn't in this checkout.
- **File cap:** the per-file risk pass covered 15 source files. I left the
  generated ESLint rule unread.
- **Cycles:** none found in the CLI, API or adapter folders I scanned.
- **Index drift:** a full reindex is advised
  (`tea-rags index-codebase --project tea-rags --force`). I did not run it.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
