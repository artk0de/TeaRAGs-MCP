## Review of `feature` against `main`

**Verdict: fix the major finding before merging.** There is 1 major and 2 minor
findings. Nothing was posted.

---

**[major] The cleanup check reports every remembered run as a leftover
collection**

**Now:** after one index run, the cleanup scan reads `code_x.last-run.json` as
belonging to a separate, nonexistent collection called `code_x.last-run`, and
removing the real project leaves the file behind
(`src/core/adapters/filesystem/last-index-run-store.ts:37`):

```ts
return join(this.snapshotsDir, `${collectionName}.last-run.json`);
```

**Why it matters:** `doctor --footprints` will list healthy projects as having
leftovers, and `--fix` will act on those false entries.

**Suggestion:** add a `CollectionArtifact` for this file to
`CollectionFootprintFactory#build`, as `RecipeMissesArtifact` does, and add
`.last-run.json` to the `STORE_FILE` pattern in
`src/bootstrap/footprint-census.ts`, with tests for both.

Rule: `recipes/storage/add-per-collection-file.md`

I ran the filename pattern on this name and got `code_x.last-run`. The leftover
classification comes from reading the code; I did not run `doctor`.

---

**[minor] "Previous run" compares durations that measure different things**

**Now:** a default run saves the time until the index became searchable, while a
`--wait-enrichments` run saves the time including enrichment, and both print the
same way (`src/cli/index-progress/report-printer.ts:69`):

```ts
this.rememberRun(status, overallMs);
```

**Why it matters:** a waiting run after a default one can look like a large
slowdown, and the saved "finished" time of a default run is earlier than the
real finish.

**Suggestion:** store whether the run waited for enrichment in `LastIndexRun`,
and say so on the `previous run:` line.

---

**[minor] No test covers the command actually remembering a run**

**Now:** the new tests build the report printer and the store directly, and no
test passes `lastRuns` through `superviseIndexing`
(`src/cli/index-progress/supervisor.ts`).

**Why it matters:** if that hand-off were dropped, the feature would silently
stop working with the tests still passing.

**Suggestion:** add a case to `tests/cli/index-progress/supervisor.test.ts` that
passes a store and checks what was saved in both the default and waiting modes.

---

### Project rules checked

- `RECIPE recipes/storage/add-per-collection-file.md → violated: last-index-run-store.ts:37`
- `RECIPE recipes/storage/write-file-atomically.md → followed: the store writes with writeFileAtomicSync`
- `RECIPE recipes/cli/report-unmeasured-result.md → not applicable: the new line reports no success or failure, and --json output keys are unchanged`
- `RECIPE recipes/testing/place-test-files-on-disk.md → followed: the test uses mkdtemp and removes the directory`
- `RECIPE recipes/testing/test-speed-without-a-stopwatch.md → followed: durations are passed in, not measured`

### Not assessed

- **Naming, incomplete changes, cohesion, architecture, dependency rules and
  stale docs:** there is no code graph for this checkout.
- **Import and call cycles:** the search for existing cycles came back empty,
  but it does not include this branch's changes.
- **Callers and history:** these come from an index that lacks the two new
  files. I did not reindex.
- **Tests:** I did not run them.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
