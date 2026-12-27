---
when:
  - write a test that needs a real git repository
  - a git test passes alone and times out in the full suite
  - set up commits, renames or a linked worktree for a test
  - git-based tests are slow because each case builds history from scratch
  - cover rename detection or blame of uncommitted edits against actual commits
when_on_review:
  - the diff adds a test that runs git commands or needs a git repository
  - the diff changes the commits, renames or worktrees that a test sets up
  - the diff changes a setup hook of a test that uses a git repository
what:
  Build the repository once with copyGitRepoTemplate or
  prebuildGitWorkingTreeFixture and give each test a copy, never run git init
  and commits in beforeEach
tags: [testing, git]
paths:
  - "tests/**/*.test.ts"
---

# Git fixtures

```ts
const copy = copyGitRepoTemplate("two-commits", (root) => {
  importFileHistory(root, [
    { content: BASE, message: "init", dates: recent },
    { content: EDITED, message: "edit a", dates: recent },
  ]);
});
```

`importFileHistory` is that test's own wrapper over `importGitHistory`
(`walk-commits-log-order-real-git.test.ts`). All shared helpers are in
`tests/core/__helpers__/`:

- `git-repo-template.ts`: runs the recipe once per process, copies the directory
  for each test. The key names the recipe; two recipes need two keys. Return
  commit ids from the recipe and read them from `copy.meta`.
- `git-history-import.ts`: writes many commits with one git process.
- `git-working-tree-fixture.ts`: a repository with uncommitted edits. Call
  `prebuildGitWorkingTreeFixture(SEED)` in `beforeAll` and
  `createGitWorkingTreeFixture(SEED)` in the test.

## Why

One git process costs 100 to 250 ms here and over a second when several suites
run at once. A `beforeEach` with eight of them exceeded the 30 s limit, and a
different file failed on each run (bd tea-rags-mcp-2z4sa, tea-rags-mcp-723i6).
Raising the timeout does not help. One history setup went from 31 processes
to 3.

## Verify

Count the git processes with `GIT_TRACE2_EVENT=<file>` before and after; the
number must not grow with the number of tests.
