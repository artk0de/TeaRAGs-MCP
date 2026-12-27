I'm writing up the report now; the checks are finished.

## Review: `feature` against `main` (commit `9351696`)

**No major findings; three minor ones.** I didn't run any tests, because this
checkout has no `node_modules`. Nothing was posted.

**Treat the automated branch-wide checks with caution.** The change review
reported base `0df0559`, tree commit `58b4457` and 71 changed files, including
benchmark fixtures. This checkout has 51 changed files, neither commit exists in
it, and the fixtures folder is absent. Its naming counts, co-change partners and
"no new architecture violations" may describe a different tree. The findings
below come from the diff and source.

### Minor

**1. Overlapping reads each run the full `git log`**

- **Now:** `src/core/adapters/vcs/git/git-cli/doc-history.ts:125-132` caches the
  result only after it arrives:
  ```ts
  const held = committedLogs.get(key);
  if (held !== undefined) return held;
  const committed = await readCommittedLog(projectRoot, headSha);
  committedLogs.set(key, committed, COMMITTED_LOG_SIZE);
  ```
- **Why it matters:** callers that arrive while the first log is still running
  also miss the cache, so the work the commit means to share is repeated.
- **Suggestion:** store the promise before the first `await` and delete it if it
  rejects. Add a test that starts two reads together and expects one `git log`;
  the new tests only read one after another.

**2. A commit made mid-read can leave stale dates**

- **Now:** the log is pinned to the `headSha` captured when the history is
  opened (`doc-history.ts:72`), but the working-tree diff at line 155 still
  compares against the current `HEAD`.
- **Why it matters:** if `HEAD` moves between opening and the first read, newly
  committed files appear in neither result and keep their old dates. The window
  is narrow.
- **Suggestion:** pass `headSha` to the diff too.

**3. The history walk has a total time limit (predates this branch)**

- **Now:** `doc-history.ts:102-107` runs `git log` through `execFileAsync` with
  a 300 s cap, and a failure returns empty maps.
- **Why it matters:** on a very large repository, a healthy but slow walk is cut
  off and the dates silently come back unknown.
- **Suggestion:** use `execWithStallGuard`, which limits silence rather than
  total run time.

### Naming

MISFIT

COLLISION

NEW_TERM

- src/core/adapters/vcs/git/git-cli/doc-history.ts:111 — `time` is an uncommon
  local name here; it was carried over from the old function, so no rename is
  needed conforming: 22; novel: 7

### Project recipes

- `RECIPE recipes/processes/share-one-expensive-load.md → violated: doc-history.ts:129`
  (finding 1)
- `RECIPE recipes/adapters/git/run-git-command.md → violated: doc-history.ts:102`
  (finding 3)
- `RECIPE recipes/api/tools/add-tool-parameter.md → followed:` the new `domain`
  description is about 20 words. The commit message doesn't record the tool-list
  size before and after, which the recipe asks for.
- `RECIPE recipes/plugins/change-plugin-content.md → followed:` version is
  0.60.1 in every changed manifest, and the changed `.claude-plugin/` files
  match `plugins/`.
- `RECIPE recipes/testing/test-with-real-git-repository.md → followed:` the new
  tests reuse the existing fixture helper.
- `RECIPE recipes/testing/place-test-files-on-disk.md → followed:` the tests use
  temporary directories and remove them.

### Observations

- **Commit scope:** `perf(git): doc histories…` also carries the boundaries
  documentation, a 310-line language test, plugin guidance and a version bump.
  Splitting it, or describing these in the message, would make the history
  easier to follow.
- **Plugin guidance:** I saw no evaluation results on this branch for the new
  `declaredBoundaries` repair guide. Check this against the eval gate for plugin
  changes.
- **Docs:** the `--linters-only` and `--force-enrichments … --languages` options
  exist, and the new `notJudged` comment matches the detector code. I didn't
  verify most of `boundaries.md`, including its per-language coverage table. The
  new language tests cover only Python, Ruby, Go and Swift.

### Coverage limits

- **Change history:** none was available for `doc-history.ts`, so I couldn't
  judge whether it is a fragile area.
- **Callers:** the call graph shows none for `openGitDocHistory`, but it is
  passed as a value at `src/bootstrap/factory.ts:1022` and `:2712`.
- **Similar code:** I didn't search for copies that might need the same change.
- **Cycles:** none found in the areas I checked.
