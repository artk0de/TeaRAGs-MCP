## Review of `feature` against `main`

**Verdict:** nothing blocking. There are three minor findings, and I'd fix the
first before merging. They come from reading the code; I didn't reproduce them
or run any tests.

### Minor

**1. `doc-history.ts:154`: the log and the working-tree diff can now use
different commits**

The committed log is now pinned to the HEAD captured when the history is opened,
but the diff still compares against whatever `HEAD` is when it first reads. If a
commit lands in between, its files are in neither result, so a changed file
keeps its old date and a new one is missing. Pass `headSha` to the diff instead
of `"HEAD"`, and add a test that commits between opening and reading.

🤖 tea-rags mr-review agent

**2. `doc-history.ts:125-131`: histories opened at the same time still each read
the log**

The cache is filled only after the log finishes, so two first reads of the same
commit both miss and both run the full `git log`. Cache the pending promise
instead, remove it if it rejects so failures are still retried, and add a
concurrent case to `doc-history.test.ts`.

🤖 tea-rags mr-review agent

**3. `doc-history.ts:45-49`: the cache limits the number of logs, not their
memory**

Each entry counts as size 1, so up to eight complete path maps stay in memory
however large the repositories are. Pass an estimated byte size for each entry
and set a byte limit, which is what `ByteBoundedLru` is designed for.

🤖 tea-rags mr-review agent

### Observations

- **Callers:** the signature of `openGitDocHistory` is unchanged, so its wiring
  in `src/bootstrap/factory.ts` needs no edit.
- **Tests:** the new cases cover reuse, a new commit, and uncommitted changes
  not leaking into a later history. They don't cover a failed log being retried,
  or two project roots at the same commit.
- **Cycles:** none found under `src/core/adapters/vcs/git/`. This reflects the
  indexed code, not a fresh graph of the branch.
- **Docs and recipes:** the documentation search turned up no contradiction, and
  no project recipe was triggered.

### Not assessed

This checkout's code graph wasn't available (still building), so these were not
checked:

- naming of the new declarations
- incomplete changes and cohesion
- architecture and dependency rules
- doc sections that reference the changed code

🤖 tea-rags mr-review agent
