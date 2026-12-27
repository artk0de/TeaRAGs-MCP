---
when:
  - run a command with the settings a project was last indexed with
  - a project indexes slowly because of limits saved on another machine
  - restore the environment stored for a registered project
  - indexing a registered project picks up my shell's chunk size instead of its
    own
  - a new command for any registered project must behave as that project was
    configured
when_on_review:
  - the diff adds or changes a use of the env field of a registry entry
  - the diff adds or changes a call of replayRegistryEnv or resolveProjectEnv,
    or the mode passed to it
  - the diff adds a command that builds a configuration for a registered project
what:
  Replay a stored project environment through replayableRegistryEnv and the
  resolver around it, never apply entry.env to the process as it is
triggers:
  - regex: 'replayRegistryEnv\(\w*[eE]ntry'
check: "replayableRegistryEnv("
tags: [registry, configuration]
paths:
  - "src/cli/**"
  - "src/bootstrap/**"
  - "src/core/api/internal/ops/**"
  - "src/core/domains/maintenance/registry/**"
---

# Replaying the stored environment

```ts
replayRegistryEnv(replayableRegistryEnv(entry), process.env);
```

This is `src/cli/commands/tune.ts`. A path that builds a configuration for a
project uses `resolveProjectEnv`
(`src/core/domains/maintenance/registry/env-resolution.ts`), which calls the
same filter and also restores the values kept in dedicated fields: model,
endpoints, codegraph flag.

Choose its mode by the run:

- `rebuild` for a first index or `--force`: the current environment wins.
- `live` for incremental runs and every read: a stored value that decides
  vectors or enrichment wins, otherwise one index mixes two configurations (bd
  tea-rags-mcp-o0qsw).

## Why

The stamp keeps throughput limits a past run happened to use. The configuration
parser treats every variable as the user's explicit choice, so a replayed limit
becomes a hard ceiling for the tuner. A concurrency of 2 from an old backend
held a 16-slot cluster near 10% of its capacity (bd tea-rags-mcp-y1ynz). The
filter keeps such a key only if the user pinned it.

Reading `entry.env` to display or compare it is fine.

## Verify

Give the test entry `INGEST_PIPELINE_CONCURRENCY=2` without a pin and expect the
key to be absent from the replayed set.
