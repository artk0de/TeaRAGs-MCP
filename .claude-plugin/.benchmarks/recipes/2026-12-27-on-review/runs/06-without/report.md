## Review of `feature` against `main` (1 commit, 3 files)

I found one major problem and two minor ones. I'd fix the major one before
merging, because the command `doctor` recommends can rebuild the wrong project.

### Major

**1. `src/cli/commands/doctor.ts:179`: the suggested fix command is wrong.**
`tea-rags index-codebase --force` names no project, so it rebuilds whatever
directory the user is in, not the damaged collection. For a stopped optimizer it
also re-embeds everything, although `tea-rags qdrant recover` clears that error
without a reindex. **Fix:**

- For an optimizer error, print `renderOptimizerRecoveryCommand(...)` with the
  collection's project alias.
- For `red`, print `index-codebase --project <alias> --force`.
- Map physical names such as `_v2` back to the registered name first, and print
  no command for a collection with no registered project.
- Assert the printed command in the new test, which currently checks only the
  name and status.

### Minor

**2. `src/cli/commands/doctor-collection-health.ts:26`: a collection that can't
be read looks healthy.** The empty `catch` drops it, so `doctor` can report no
damage when it never managed to check. **Fix:** return the unreadable names
separately, print them as `[WARN]`, include them in `--json`, and add a test
where `getCollectionInfo` rejects.

On line 25, also replace `startsWith("error")` with the existing
`isOptimizerFailure`, so `doctor` and the status output share one definition of
failure.

**3. `website/docs/usage/advanced/project-registry.md`, "Doctor and Recovery":
the docs miss the new output.** The summary-line table and the `--json` example
don't show the collection lines or the `collections.degraded` key. **Fix:** add
both, including what `red` and an optimizer error mean and which command repairs
each.

### Naming

MISFIT

- n/a COLLISION
- n/a NEW_TERM
- n/a

conforming: n/a; novel: n/a

Naming was **not assessed**: there is no code graph for this checkout, so `n/a`
doesn't mean the names passed.

### What the review didn't cover

- **Tests:** I didn't run them, and this checkout has no `node_modules`.
- **Project-wide checks:** incomplete-change, cohesion, architecture, dependency
  and doc-reference checks couldn't run for the same code-graph reason. I judged
  those from the diff and searches, and no project recipe was triggered.
- **Cycles:** none were reported under `src/cli/commands`, but that reflects the
  indexed code. From the diff, the new file only imports a type, so I see no new
  cycle.
- **Similar code:** I didn't run the similar-code scan for sibling places that
  should have changed too.
- **Callers:** none were found for `runDoctor`, which is only a lower bound.

Nothing was posted.
