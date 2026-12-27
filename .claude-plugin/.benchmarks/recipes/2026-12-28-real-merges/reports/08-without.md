## Review: `feature` vs `main` (one commit, `c430e9e`)

No major problems. The cache does what the commit says for an unchanged `HEAD`,
and uncommitted marks go onto copies, so they don't leak into later reads. There
are three minor findings, all from reading the code; I did not reproduce them or
run the tests.

### Findings

**1. [minor] A commit made mid-read can be missed**
`src/core/adapters/vcs/git/git-cli/doc-history.ts:154`

- **Now:** the committed log is pinned to the `HEAD` read when the history is
  opened (line 65), but the working-tree diff still compares against whatever
  `"HEAD"` is when it runs.
- **Why it matters:** if a commit lands between those two moments, its files
  appear in neither result and keep their older dates. Before this change, both
  were read at the same later point. The window is narrow.
- **Suggestion:** pass `headSha` to the diff in place of `"HEAD"`, and add a
  test that commits between opening the history and reading it.

**2. [minor] The cache can hold eight full copies of one repository's history**
`src/core/adapters/vcs/git/git-cli/doc-history.ts:49`

- **Now:** entries are keyed by root and commit, and the limit counts entries
  rather than their size.
- **Why it matters:** each new commit adds another whole-history pair of maps
  and keeps the old ones until eight are held. On a large repository, a
  long-running server retains all of them. I did not measure the memory.
- **Suggestion:** key by `projectRoot` alone and store `headSha` with the value,
  so a new commit replaces that root's old entry.

**3. [minor] The `perf(git)` commit carries unrelated work**

- **Now:** besides the cache, the commit changes 51 files in total. These
  include a new declared-boundaries repair guide and its harness copies, a
  339-line `website/docs/usage/advanced/boundaries.md`, a 310-line test, a tool
  description and a plugin version bump to 0.60.1.
- **Why it matters:** the history and release notes will file all of it under a
  git performance change, and reverting the cache would revert the rest too.
- **Suggestion:** split it into the cache commit (`doc-history.ts` and its test)
  and separate commits for the boundaries work.

### Naming

MISFIT

- none

COLLISION

- none

NEW_TERM

- src/core/adapters/vcs/git/git-cli/doc-history.ts:111 — `time` is an uncommon
  local name here; it is existing code that moved, so no rename is needed

conforming: 22; novel: 7

### Project rules

`RECIPE recipes/api/tools/add-tool-parameter.md → followed: the changed parameter description in src/core/api/tools/codegraph.ts is under 20 words`

### Checked

- **Callers:** `openGitDocHistory` keeps its signature. It is wired in twice in
  `src/bootstrap/factory.ts`.
- **Cycles and architecture:** nothing new was reported.
- **Tests:** they cover the cache hit, a new commit and uncommitted changes.
  They don't cover eviction or finding 1.

### Limits of this review

- **Index results may not match this checkout:** the automated review reported a
  base commit (`0df0559`) that doesn't exist in this repository, and 71 changed
  files where git shows 51. I took the diff from git, so treat the naming,
  architecture and cycle results as indicative.
- **Not assessed:** git history signals for `doc-history.ts` weren't ready, so I
  couldn't judge how fragile it is or who owns it.
- **Not checked:** I did not verify the new website and guide text against the
  code. Part of the automated review's output was also cut off by its size
  limit.
- **A prior review in the index:** a search listed a benchmark report that
  appears to review this same commit. I did not open it.
