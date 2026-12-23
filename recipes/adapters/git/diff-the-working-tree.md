---
when:
  - find out which files the user changed and has not committed
  - compare the files on disk with a commit
  - list the added lines of an uncommitted edit
  - brand new files are missing from the patch of uncommitted changes we show
  - users hit index.lock on their own commit while we diff their changes
what:
  Run git diff against the working tree through execWorktreeDiffOnScratchIndex,
  never on the user's own index
triggers:
  - '"diff",'
check: "execWorktreeDiffOnScratchIndex("
tags: [git, working_tree]
strength: must
paths:
  - "src/core/adapters/vcs/git/**"
---

# Diffing the working tree

```ts
const out = await execWorktreeDiffOnScratchIndex(
  repoRoot,
  ["diff", "--name-status", "-z", base],
  {
    stallTimeoutMs,
  },
);
```

`git diff` refreshes the index and takes its lock. On the user's index that
races with their own git commands. The helper copies the index into a temporary
directory, runs there and removes the copy.

`prepareScratchIndex` in the options lets you add untracked files to the copy.

Definition and examples: `src/core/adapters/vcs/git/git-cli/working-tree.ts`.
