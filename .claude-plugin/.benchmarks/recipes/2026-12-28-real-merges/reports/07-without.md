# Review: current branch against `main`

**Verdict: fix two issues before merging.** There are 2 major and 2 minor
findings.

**The commit message covers only a small part of the change.** `310da26` says
`index-codebase` now shows the previous run. It also adds the whole
`tea-rags boundaries import | sync | check` command, about 3,900 inserted lines
across 41 files in total. Anyone reading the history or a generated changelog
won't learn that the command exists. Split the commit, or describe both
features.

## Findings

**[major] `doctor --footprints` will report every last-run file as a leftover of
a deleted collection**

**Now:** each finished index run writes `<collection>.last-run.json` into the
snapshots directory (`src/core/adapters/filesystem/last-index-run-store.ts:37`):

```ts
return join(this.snapshotsDir, `${collectionName}.last-run.json`);
```

**Why it matters:** the list of known suffixes in
`src/bootstrap/footprint-census.ts:74` lacks this one, so `code_x.last-run.json`
is read as belonging to a collection named `code_x.last-run`. No such collection
exists, so `--fix` would delete the file. I ran the pattern on a sample name and
got that result.

**Suggestion:** handle it like `recipe-misses`: add the suffix to that pattern
and add a matching artifact under `src/core/domains/maintenance/footprint/`, so
removing or clearing a collection deletes the file.

**[major] "Previous run" can show a duration that leaves out enrichment**

**Now:** the run is recorded whenever the status is printed
(`src/cli/index-progress/report-printer.ts:69`). Without `--wait-enrichments`,
that happens as soon as search is ready, while enrichment is still running:

```ts
this.rememberRun(status, overallMs);
```

**Why it matters:** the next run says the previous one "finished" at a time and
took a duration that may cover only embedding. It can't be compared with a run
that waited.

**Suggestion:** store whether the run waited for enrichment, and label the line
accordingly (for example "searchable after"). The other option is to record only
runs that reach `done`.

**[minor] The graph facade now holds a read pipeline of its own**

**Now:** a new private step gathers the lookups and builds the production graph
inside the facade (`src/core/api/internal/facades/graph-facade.ts:952`):

```ts
private async readProductionGraph(addr: GraphAddressing): Promise<FileDependencyGraph | undefined> {
```

**Why it matters:** the project rule names a private async pipeline step on a
facade as a shape to avoid, and this file is already large.

**Suggestion:** move the read and the two new public methods' logic into an Ops
class under `api/internal/ops/`, leaving the facade to delegate.

Rule: `recipes/api/add-facade-method.md`

**[minor] The new facade reads are only exercised through a stand-in**

**Now:** `countBoundaryPermissionUses` and `listProductionLanguages`
(`src/core/api/internal/facades/graph-facade.ts:929`) have no direct test. My
search of `tests/` found these names only in the command and counting tests.

**Why it matters:** a mistake in how the real graph is read, or in the
no-codegraph case, would pass those tests.

**Suggestion:** add cases to
`tests/core/api/internal/facades/graph-facade-architecture-report.test.ts`.

## Naming

### Naming

MISFIT

- src/core/api/internal/ops/boundary-draft-yml.ts:17 — [minor] the YAML document
  local is called `document`; similar code uses a shorter name; rename to `doc`,
  as in `CollectionsYamlEditor#add`

COLLISION

- none

NEW_TERM

- src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/boundary-permission-uses.ts:6
  — `BoundaryPermissionUse` introduces "use" where "usage" already appears;
  consider `BoundaryPermissionUsage`
- src/core/adapters/boundary-linters/eslint/layer-draft.ts:229 — `directory`
  where nearby code tends to say `dir`; optional

conforming: 561; novel: 281

I left out three suggestions that would have added `Args`, `_COMMAND` or `_FILE`
to names that are none of those things.

## Observations

- `boundaries check` exits 1 when a linter config is unsupported, even if the
  code is clean (`src/cli/commands/boundaries-check.ts:135`). The help text only
  mentions violations and linters out of sync.
- `BoundaryLinterOps#staleGeneratedFiles` has no caller in the indexed code.
- I found no tracked user documentation for the `boundaries` command, only
  design notes under `docs/superpowers/`.
- The generic parameter names `files` and `members` in `layer-draft.ts` could
  say what they hold (`draftFiles`, `draftMembers`).

## Architecture checks

Repair files loaded: `repair/stableDependencies.md` (No remedy).

- **`boundary-linter-ops.ts` → `adapters/boundary-linters` (new):** no fix
  needed. `.claude/rules/domain-boundaries.md` permits it: "`core/api/` | domain
  modules, `contracts/`, `primitives/`, `adapters/`".
- **`bootstrap` → `adapters/llama-server` (reported away from the diff):** no
  fix needed. The same table lets `bootstrap/` import
  `core/{contracts, primitives, adapters}/`.
- **`report-printer.ts` → `api/public/project-format.ts` (already on `main`):**
  cheap to fix. Import the five `format*` functions from
  `src/core/api/public/index.ts`, adding them to its exports.

## Project rules

| Rule                                                            | Result                                                                                      |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `recipes/api/add-facade-method.md`                              | Violated, see the facade finding                                                            |
| `recipes/collections/address-physical-collection.md`            | Followed: the new store is a per-project file keyed by collection name, like snapshot files |
| `recipes/trajectory/codegraph/write-totals-from-partial-run.md` | Not applicable: the draft's counts are read from the whole graph                            |
| `recipes/explore/match-path-pattern.md`                         | Not applicable: no search takes a path glob                                                 |
| `recipes/explore/attribute-working-tree-files.md`               | Not applicable: linter files are not served per collection                                  |

## What this review did not cover

- **History-based risk:** fragile areas and single-owner style were not
  assessed, because git history was still unavailable for most touched files.
- **Symbol map:** it covered the 15 riskiest of about 30 source files. I read
  every source hunk.
- **Index lag:** the index is behind the branch. "No import cycles" and the
  caller results describe the indexed graph.
- **Tests:** I did not run them.

Nothing was posted.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
