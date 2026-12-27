---
when:
  - attribute a commit to the functions it touched
  - a method nobody edited shows commits of its neighbour
  - tell which functions the uncommitted edits of a file touched
  - work out which functions a given commit modified from its patch
  - after a file is renamed every function in it gets the commit of the rename
when_on_review:
  - the diff computes a line diff between two versions of a file
  - the diff assigns commits or changed lines to chunks or functions
  - the diff changes at which path the parent version of a file is read
what:
  Diff with context 0 and test overlap with changedRowsInRange, never use the
  hunk span of a default diff
triggers:
  - "structuredPatch("
check: "context: 0"
tags: [git, diff]
paths:
  - "src/core/domains/trajectory/git/**"
---

# From a hunk to a chunk

```ts
import { changedRowsInRange } from "./offset-tracker.js";

const patch = structuredPatch(
  filePath,
  filePath,
  oldContent,
  newContent,
  "",
  "",
  {
    context: 0,
  },
);
for (const hunk of patch.hunks) {
  const changed = changedRowsInRange(hunk, range); // { added, deleted } or null
}
```

A default diff adds four unchanged rows on each side, and `newStart` /
`newLines` include them. Every short method next to an edit then gets the
commit.

`changedRowsInRange` also settles deletions: a pure deletion counts only when it
lies strictly inside the range. One between two chunks belongs to neither, as in
`git log -L`.

Two more inputs must match:

- Read the parent side at `previousPath ?? path`. At the new path it is empty,
  and the rename lands on every chunk of the file.
- Ranges are HEAD rows. Chunks of an edited file are carried over first by
  `carryDirtyChunkMapOntoHead` (`working-rows.ts`).

Why: a chunk never edited after creation had 4 commits instead of 1
(tea-rags-mcp-z3cnd). It affected commit counts, age and bug-fix rate
everywhere, and the suite was green.

Verify against git itself:
`tests/core/domains/trajectory/git/infra/walk-commits-context-rows-real-git.test.ts`.
