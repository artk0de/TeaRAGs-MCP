---
when:
  - collect the commit history of a set of files
  - a file moved to another directory shows a single commit
  - add up lines changed per file from the git log
  - compute commit count or first author per file across moves
  - a new file at a path used before shows the history of the file that moved
    away
when_on_review:
  - the diff adds or changes a git log read limited to a list of paths
  - the diff adds up commits, lines or authors per file from commit records
  - the diff sorts, merges or caches commit records
what:
  Query through sliceCommitsFollowingRenames and fold with resolveHeadPaths or
  aggregateFileChurnFollowingRenames, never key commits by the path they
  recorded
triggers:
  - "await adapter.readCommitFileNumstatForPaths("
check: "sliceCommitsFollowingRenames("
tags: [git, rename]
paths:
  - "src/core/domains/trajectory/git/**"
---

# History across a rename

```ts
const entries = await sliceCommitsFollowingRenames(
  async (queried) =>
    (await adapter.readCommitFileNumstatForPaths(queried, timeoutMs)).map(
      (entry) => ({ ...entry, changedFiles: entry.files }),
    ),
  batch,
);
const churn = aggregateFileChurnFollowingRenames(entries);
```

An old commit names the file by its old path. The first helper asks again with
each earlier path until none is new; the second assigns every row to the path
the file has at HEAD.

Keep the order git printed. The alias map is built from newest to oldest, so:

- do not sort the entries by date first: a rebased series shares one second;
- do not join the results of separate queries per path: an old path created
  again later would merge with the moved file.

Persisted rows keep the recorded path and are resolved on each read.

Why: after a directory rename every file had `commitCount: 1` while its chunks
had 20 to 30. The chunk side had been fixed first, the file side was missed
(tea-rags-mcp-z8w16, aikfk).

Verify:
`tests/core/domains/trajectory/git/infra/file-churn-rename-following.test.ts`
and `walk-commits-rename-real-git.test.ts`; cover a path that is re-created
after the rename.
