## Review: `perf(git): doc histories of one HEAD share the committed log`

No major findings; nothing here blocks the merge. I found three minor ones. I
did not run the tests, because this checkout has no `node_modules`.

### Findings

**[minor] Requests that arrive together still each read the whole log**

**Now:** the result is stored only after the log has been read, so a second
request for the same commit, arriving meanwhile, finds nothing and starts its
own read (`src/core/adapters/vcs/git/git-cli/doc-history.ts:127`):

```ts
const held = committedLogs.get(key);
if (held !== undefined) return held;
const committed = await readCommittedLog(projectRoot, headSha);
committedLogs.set(key, committed, COMMITTED_LOG_SIZE);
```

**Why it matters:** on a large repository, parallel reviews repeat the slow
command this change is meant to share, and each holds its own copy of the
result.

**Suggestion:** cache the promise before the first `await`, drop it if it
rejects, and add a test that opens two histories at once and counts one `log`
run.

Rule: `recipes/processes/share-one-expensive-load.md`

**[minor] A commit made during a read can disappear from the result**

**Now:** the log stops at the commit recorded when the history was opened, but
the working-tree comparison uses whatever `HEAD` is later
(`doc-history.ts:154`):

```ts
["diff", "--no-ext-diff", "--name-status", "--relative", "HEAD"],
```

**Why it matters:** files committed in between show up in neither step, so they
keep their older date and a stale doc section can look current. A similar gap
existed before this branch; pinning the log starts it slightly earlier.

**Suggestion:** pass `headSha` to this diff too, so those files are
conservatively marked as uncommitted.

**[minor] The log read still has a total time limit**

**Now:** the command changed here is still killed after 300 seconds, even if it
is making progress (`doc-history.ts:102`). This predates the branch.

**Why it matters:** on a repository where the log takes longer, both history
maps come back empty.

**Suggestion:** run it through `execWithStallGuard`, which limits silence rather
than total time.

Rule: `recipes/adapters/git/run-git-command.md`

### Observations

- **Memory:** the cache holds up to eight full logs however large they are, and
  each new commit adds one while the old one stays. Keeping one entry per
  project root, replaced when `HEAD` moves, would avoid that.
- **Callers:** the history's interface is unchanged. A text search shows it is
  wired in at two places in `src/bootstrap/factory.ts`.

### Project rules checked

- `RECIPE recipes/processes/share-one-expensive-load.md → violated: doc-history.ts:127`
- `RECIPE recipes/adapters/git/run-git-command.md → violated: doc-history.ts:102 (older than this branch)`
- `RECIPE recipes/testing/test-with-real-git-repository.md → followed: the new tests copy a prebuilt repository through datedRepo()`
- `RECIPE recipes/testing/test-speed-without-a-stopwatch.md → followed: the test counts log runs, not time`
- `RECIPE recipes/testing/place-test-files-on-disk.md → followed: files go into the fixture's temporary directory`

### Naming

Not assessed: this checkout has no code graph.

### Coverage of the review

- **Not assessed:** incomplete changes, cohesion, architecture, dependency norms
  and doc references, for the same missing code graph.
- **Import cycles:** none found under `adapters/vcs/git`. This comes from the
  existing index, not this checkout's code.
- **Tests:** the three new cases cover reuse, a new commit and uncommitted
  changes not leaking. None covers parallel requests, a commit during a read, or
  a failed read followed by a retry.
- **Docs:** my search turned up no documented behaviour that this change
  contradicts.

Reviewed with [TeaRAGs](https://github.com/artk0de/TeaRAGs-MCP) 🦖🍵
