---
when:
  - add a new environment variable that changes how a project is indexed
  - an environment variable works from the shell but is lost in later runs
  - rename an environment key and keep the old spelling working
  - make a hardcoded limit such as the parser process count configurable through
    env
  - changing an environment variable asks for a reindex that is not needed or
    never asks for one that is
when_on_review:
  - the diff adds, renames or removes a variable name read in config/parse.ts,
    old spellings included
  - the diff adds or changes a row of REGISTRY_ENV_GROUP_TABLE or a put call in
    config/env-snapshot.ts
  - the diff changes a default in config/schemas.ts from a fixed value to one
    computed per run, or back
what:
  Declare the key in the REGISTRY_ENV_GROUP_TABLE of registry-env-groups.ts with
  its consequence, then read it in config/parse.ts and emit it in
  config/env-snapshot.ts
tags: [configuration, registry]
paths:
  - "src/bootstrap/config/**"
  - "src/core/contracts/registry-env-groups.ts"
  - "src/core/domains/maintenance/registry/**"
---

# A new environment key

1. `src/bootstrap/config/parse.ts`: read it, new name first, old spellings after
   it.

```ts
chunkMaxFileLines: env("TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES", "GIT_CHUNK_MAX_FILE_LINES"),
```

2. `src/bootstrap/config/schemas.ts`: type, bounds, default.
3. `src/core/contracts/registry-env-groups.ts`: one row with `canonical`,
   `aliases` in the order of step 1, and `consequence`: `chunk-set` if it moves
   chunks or vectors, `enrichment:git` or `enrichment:codegraph` if it changes
   that payload, `runtime` if it only changes speed or location.
4. `src/bootstrap/config/env-snapshot.ts`: `put("<CANONICAL>", value)`.

A default computed per run (batch size by GPU, chunk size by language) also goes
to `ADAPTIVE_DEFAULT_ENV_KEYS`, so that only a value the user set is stored.
Secrets and server settings stay out of the table.

## Why

Step 4 does not compile without step 3, but nothing links step 1 to the table: a
missing row or a different alias order fails only in the test. A wrong
`consequence` hides the reindex the user needs, or demands one for nothing. The
key also decides what a new project may inherit from another one (bd
tea-rags-mcp-h4l6k).

## Verify

`npx vitest run tests/core/domains/maintenance/registry/env-groups.test.ts tests/bootstrap/env-snapshot.test.ts`
