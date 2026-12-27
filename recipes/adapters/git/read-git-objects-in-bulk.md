---
when:
  - read the content of many files at an older commit
  - walk the history and look at file versions
  - compare the text of the changed files before and after each commit
  - loading old file versions takes minutes and spawns thousands of git
    processes
  - the chunk history step crawls while the machine fills with short-lived git
    processes
when_on_review:
  - the diff adds or changes a read of file content at a commit, tree or blob id
  - the diff adds, passes on or closes a reader made by createCatFileBatch
what:
  Read through one createCatFileBatch reader and close it at the end, never one
  git process per object
triggers:
  - '"cat-file"'
  - '"show",'
check: "createCatFileBatch("
tags: [git, performance]
paths:
  - "src/core/adapters/vcs/git/**"
  - "src/core/domains/trajectory/git/**"
  - "src/core/api/internal/**"
---

# Reading many git objects

```ts
const blobs = createCatFileBatch(repoRoot);
try {
  const text = await blobs.read(commit, path);
} finally {
  await blobs.close();
}
```

One long-lived `git cat-file --batch` opens the pack once. A process per object
took 24 minutes for 41 442 reads; an in-process pack reader ran out of memory.

The caller that opens the reader closes it. An injected reader is not yours to
close.

Full rule: `.claude/rules/git-cat-file-batch.md`.
