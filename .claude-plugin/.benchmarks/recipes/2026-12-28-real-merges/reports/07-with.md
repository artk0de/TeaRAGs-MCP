**Verdict: fix the two major findings before merging.** The branch has 2 major
and 3 minor findings. Nothing was posted, and I ran no tests or build.

## Major

**[major] Every indexed project will show up as having leftover data from a
deleted one**

**Now:** each index run writes a new per-collection file
(`src/core/adapters/filesystem/last-index-run-store.ts:37`):

```ts
return join(this.snapshotsDir, `${collectionName}.last-run.json`);
```

**Why it matters:** the leftover-storage scan
(`src/bootstrap/footprint-census.ts:74`) doesn't know this suffix. It reads
`code_x.last-run.json` as belonging to a collection named `code_x.last-run`,
which doesn't exist, and project removal doesn't delete the file either. I
confirmed the name parsing by running the scan's pattern, not the whole cleanup.

**Suggestion:** register the file as a collection artifact in
`CollectionFootprintFactory#build`, and add `.last-run.json` to the scan's
`STORE_FILE` suffixes.

Rule: `recipes/storage/add-per-collection-file.md`

**[major] `boundaries check` can pass while changed files were never judged**

**Now:** when files changed after the last index run, the check prints a notice
but the exit code ignores it (`src/cli/commands/boundaries-check.ts:107`):

```ts
const hasViolation = code.state === "judged" && code.violations.length > 0;
return hasViolation || linters.some(({ state }) => state !== "inSync") ? 1 : 0;
```

**Why it matters:** a new forbidden import in one of those files exits 0, so a
CI job or commit hook lets it through.

**Suggestion:** have `boundaryCheckExitCode` return 2 when `code.treeNotice` is
set and nothing else failed, and add a test for that case.

Rule: `recipes/cli/report-unmeasured-result.md`

## Minor

**[minor] The only commit doesn't mention the main feature**

**Now:** the subject is
`feat(cli): index-codebase shows when the previous run finished and how long it took`,
but the commit also adds `tea-rags boundaries import | sync | check`
(`src/cli/commands/boundaries.ts:229`).

**Why it matters:** release notes built from commit subjects will leave out a
new command that runs the project's ESLint config.

**Suggestion:** split the work into two commits, each with its own subject.

**[minor] The new command has no user documentation**

**Now:** `boundaries` is registered in the CLI
(`src/cli/commands/boundaries.ts:229`), but the only Markdown mentioning it is
the design spec and plan under `docs/superpowers/`.

**Why it matters:** users won't find the exit codes, or learn that all three
subcommands can execute project code.

**Suggestion:** add a `boundaries` page under `website/docs/usage/advanced/`.

**[minor] The graph facade gains a private processing step**

**Now:** `readProductionGraph` assembles the graph inside the facade
(`src/core/api/internal/facades/graph-facade.ts:952`).

**Why it matters:** the project's facade rule names this shape as one to avoid,
and this facade is already large.

**Suggestion:** move the read and the two new operations into an Ops class under
`src/core/api/internal/ops/`, leaving delegation in the facade.

Rule: `recipes/api/add-facade-method.md`

## Observations

- **Existing deep import:** `report-printer.ts` imports
  `api/public/project-format.js` past the public index. This predates the
  branch. The cheap fix is to export its five `format…Line(s)` functions from
  `src/core/api/public/index.ts` and import them from there.
- **New dependency direction:** `boundary-linter-ops.ts` depending on the linter
  adapters was flagged, but it is allowed.
  `.claude/rules/domain-boundaries.md:33` lets `core/api/` import `adapters/`.
- **Import cycles:** none found in the new linter, boundary ops, boundary
  command or project-config files.
- **Test gaps:** I found no test for the stale-index notice, or for how the
  leftover scan treats the new file.

### Naming

MISFIT

- none COLLISION
- none NEW_TERM
- none worth a rename

conforming: 561; novel: 281

I dropped three suggested suffixes (`Args`, `_COMMAND`, `_FILE`) that came only
from where the code sits and don't fit what these names mean. Some generic local
names (`report`, `tree`, `out`) were noted, but I don't think they need
changing. 11 test files weren't checked.

## Project rules checked

| Rule (under `recipes/`)                   | Result                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| `storage/add-per-collection-file`         | violated: `last-index-run-store.ts:37`                                 |
| `cli/report-unmeasured-result`            | violated: `boundaries-check.ts:107`                                    |
| `api/add-facade-method`                   | violated: `graph-facade.ts:952`                                        |
| `collections/collection-of-a-path`        | followed: uses `resolveBaseIndexEntry`                                 |
| `config/apply-project-settings`           | followed: goes through `resolveProjectEnv`, same mode as `call`        |
| `collections/address-physical-collection` | followed: per-project file keyed by alias                              |
| `errors/throw-typed-error`                | followed: new error classes are typed                                  |
| `storage/write-file-atomically`           | followed for the run record; draft and linter files aren't state files |
| `ingest/admit-a-path`                     | not applicable: the walk lists files for ESLint, not for the index     |
| `processes/keep-event-loop-free`          | not applicable: one-shot CLI process                                   |
| `processes/end-wait-at-deadline`          | not applicable: no timeout added or changed                            |
| `maintenance/drift/report-stale-index`    | not applicable: the notice isn't a drift monitor                       |

## What this review didn't cover

- **File cap:** the history scan was limited to 15 of the roughly 30 source
  files. I read the source diff for all of them, but not the test diffs.
- **Skipped checks:** callers of changed symbols, similar code that usually
  changes together, the list of tests at risk, and style against neighbouring
  code.
- **Docs:** I didn't verify the existing doc sections that cite changed code,
  including `website/docs/extending/adding-linter-adapters.md`.
- **Stale index:** it was built from a different checkout and commit, so history
  and graph results may lag this branch. I did not reindex.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
