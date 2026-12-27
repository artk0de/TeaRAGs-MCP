## Review of `feature` against `main`

**Verdict: fix the major finding before merging.** There is 1 major and 2 minor
findings, in one commit (6 files), with no uncommitted changes. Nothing was
posted.

### Major

**`src/core/adapters/filesystem/last-index-run-store.ts:37`**

The new `<collection>.last-run.json` file is unknown to the footprint cleanup:
`src/bootstrap/footprint-census.ts` reads it as belonging to a separate
collection, `<collection>.last-run`. So `tea-rags doctor --footprints` would
report a leftover for healthy projects and `--fix` would delete the history,
while removing a real collection leaves the file behind. Add `.last-run.json` to
the census's `STORE_FILE` pattern and to the suffixes `SnapshotArtifact#remove`
deletes (`src/core/domains/maintenance/footprint/snapshot-artifact.ts`), with a
test for each.

🤖 tea-rags mr-review agent

I checked the census pattern against `code_x.last-run.json`, and it returns
`code_x.last-run`. The effect on `doctor` and removal comes from reading the
code; I did not run either.

### Minor

**`src/cli/index-progress/report-printer.ts:83`**

[minor] Without `--wait-enrichments`, the recorded time stops when the index
becomes searchable, but with it the time includes enrichment. The "previous run"
line can therefore compare two different things, and "finished" is wrong for a
run still enriching in the background. Store which mode the run used and show it
on that line.

🤖 tea-rags mr-review agent

**`tests/cli/index-progress/report-printer-last-run.test.ts:38`**

[minor] The new tests build the printer directly, and I found no test that
passes the store through `superviseIndexing` or the command. Dropping that
pass-through in `src/cli/index-progress/supervisor.ts` would silently turn the
feature off. Add a case to `tests/cli/index-progress/supervisor.test.ts` that
supplies `lastRuns` and checks a record is written.

🤖 tea-rags mr-review agent

### What was not checked

- **Tests, type check and build:** not run, because this checkout has no
  `node_modules`.
- **Naming, cohesion, incomplete changes, architecture, dependency rules and doc
  references:** not assessed, because this checkout has no code graph yet.
- **Import cycles:** not assessed for the new imports. The empty cycle result
  came from the existing index.
- **Callers:** looked up in the existing index too, so call sites added by this
  branch may be missing.
- **Project recipes:** none were triggered by this diff.
- **Failure-prone or single-owner code:** nothing flagged in the three existing
  files that had history.
