---
when:
  - decide by path or ignore file whether something belongs to the index
  - ignored files appear in the results or in the graph
  - walk the project tree for another purpose than indexing
  - the file watcher reacts to changes in folders excluded by a nested gitignore
  - leave the files we would never index out of git history analysis
when_on_review:
  - the diff adds or changes code that reads .gitignore, .contextignore or
    another ignore file, or builds an ignore() matcher
  - the diff adds a directory walk or a git file listing over the project tree
  - the diff adds, moves or removes a call of ignores(path) or a use of a
    PathIgnoreFilter
  - the diff adds a condition that drops files by their path before they are
    indexed, enriched or watched
what:
  Ask the scanner's combined filter from FileScanner#getIgnoreFilter, never read
  .gitignore or test one ignore layer yourself
tags: [ignore, scanner, git]
paths:
  - "src/core/domains/ingest/**"
  - "src/core/domains/trajectory/**"
  - "src/core/api/internal/**"
---

# Which files are indexed

```ts
const enrichmentRun = this.setupEnrichmentHooks(chunkPipeline, {
  // …
  ignoreFilter: scanner.getIgnoreFilter(),
});
```

- A consumer takes a `PathIgnoreFilter` and asks `ignores(relativePath)`.
- The filter holds two layers. Git exclusions are the floor: nested `.gitignore`
  files, `info/exclude` and global excludes. Above it lies one `ignore()`
  instance with the defaults, the project's ignore files and the per-call
  patterns.
- No `!` in `.contextignore` lifts a git exclusion.
- The filter stays on the main thread. Send a worker explicit paths;
  `buildCallRequest` refuses a call without them.
- Test a directory with a trailing slash. `FileScanner#walkDirectory` does, so
  that `*` with `!*/` still descends.

Why: with one layer missing, two consumers work on different file sets. The
migration corpus took files the project ignores (bd tea-rags-mcp-vx81b), and a
whitelist without the slash indexed 0 files without an error (bd
tea-rags-mcp-kgjzq).

Verify: use a nested `.gitignore` and a `.contextignore` in the fixture. See
`scanner-git-floor.test.ts` and `scanner-ignore-precedence.test.ts`.
