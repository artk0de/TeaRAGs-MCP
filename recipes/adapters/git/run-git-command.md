---
when:
  - call git and read its output
  - a git command on a large repository is killed by its timeout
  - the user cannot commit because index.lock is left behind
  - get the list of tags or branches that contain a commit
  - child git processes keep running after the server has stopped
when_on_review:
  - the diff adds or changes a call that starts a git process
  - the diff changes the timeout, environment or output parsing of a git command
  - the diff adds an import from adapters/vcs to a domain
what:
  Run git through execFileAsync or execWithStallGuard with
  resolveGitExecutable(), never spawn "git" directly or limit the total time of
  a history walk
triggers:
  - '("git", ['
check: "resolveGitExecutable("
tags: [git, process, performance]
paths:
  - "src/core/**"
---

# Running git

| Command                         | Helper                                          |
| ------------------------------- | ----------------------------------------------- |
| short, bounded output           | `execFileAsync` (`git-cli/exec.ts`)             |
| listing, log, blame, any stream | `execWithStallGuard` (`stall-guard-exec.ts`)    |
| synchronous                     | `execFileSync` with `buildGitChildProcessEnv()` |

```ts
const out = await execWithStallGuard(
  resolveGitExecutable(),
  ["ls-files", "-z"],
  { cwd: repoRoot, stallTimeoutMs: TREE_LISTING_STALL_MS },
);
```

What the helpers do for you:

- `GIT_OPTIONAL_LOCKS=0`, so a read never takes the lock of the user's index;
- the child is registered and killed when the server stops;
- the guard measures silence, not the total time.

For a history walk use at least `BULK_LOG_STALL_FLOOR_MS` (10 minutes). Git
prints nothing while it computes the numbers of one giant commit.

Ask git for `-z` when you read paths; without it unusual names come quoted.

New git features belong to the adapter under `src/core/adapters/vcs/git/`. A
domain gets them through the adapter, and imports helpers only from
`adapters/vcs/index.js`.

## Why

A 60 s total limit killed a healthy `git log` that needed 123 s, and git
enrichment failed (bd tea-rags-mcp-w2dlu). Read-only tools left `index.lock` in
the user's tree (bd tea-rags-mcp-s5kpv). Children survived the server (bd
tea-rags-mcp-w26dc).

## Verify

`npx vitest run tests/core/adapters/vcs/git/git-child-env-guard.test.ts`
