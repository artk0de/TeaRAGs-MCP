---
title: Project config (.tea-rags/)
sidebar_position: 1.5
---

# Project config (`.tea-rags/`)

A project carries its own indexing configuration in a `.tea-rags/` directory at
the project root. The root is the registry entry's `path`, never a walk up from
the current directory, so an MCP server started elsewhere reads the same files
an index run does. For a path with no registry entry yet (first index,
`tea-rags init`), the root is the indexed path.

```text
<project>/.tea-rags/
  config.yml              # committed: how this project is indexed
  config.local.yml        # gitignored: this machine's backends
  collections.yml         # committed: reserved for sub-collection declarations
  collections.local.yml   # gitignored: per-machine overrides
  .contextignore          # committed
  .contextignore.local    # gitignored
```

`collections.yml` is reserved. `tea-rags init` writes it as a commented example
only; nothing reads declarations from it yet.

## `config.yml` and `config.local.yml`

```yaml
env:
  EMBEDDING_MODEL: unclemusclez/jina-embeddings-v2-base-code:latest
  INGEST_CHUNK_SIZE: "2000"
  CODEGRAPH_ENABLED: "true"
```

`config.local.yml` overlays `config.yml` key by key: a nested map merges, a
scalar or list in the local file replaces the committed value. Commit
`config.yml` so the whole team indexes the same way; keep machine-specific
backends (`EMBEDDING_BASE_URL`, `OLLAMA_*`, `QDRANT_*`) in `config.local.yml`
and out of version control.

Keys are the canonical names of the per-project index settings that
[`tea-rags projects set-env`](/usage/advanced/project-registry) accepts; a
deprecated spelling is read as its canonical key. A file is rejected with an
error naming the key and the file when it contains:

- a secret (`*_API_KEY`), which is never persisted anywhere;
- a process setting outside that vocabulary (`DEBUG`, `SERVER_TRANSPORT`, ports,
  timeouts);
- an unknown key.

A broken project config fails the index run instead of being skipped.

## Precedence: live and rebuild runs

The registry stamp records how an index was built. Environment variables state
what the next rebuild should use. The project config is the project's truth and
outranks both.

| Mode                                                                     | Index-shaping groups                                                                              |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| **live** — search, incremental index, auto-update, `--force-enrichments` | `config.local.yml > config.yml > registry > code default`                                         |
| **rebuild** — first index of a collection, `--force` / `forceReindex`    | `config.local.yml > config.yml > env > registry > code default`; result stamped into the registry |

Environment variables are not consulted for index-shaping groups in live runs,
neither the CLI invocation's environment nor the MCP server's spawn environment.
To change a recorded index-shaping value from the shell, export it in front of
`tea-rags index-codebase --force`, or write it into `config.yml`.

Runtime groups (concurrency, timeouts, tuning) describe the process, not the
index: `config.local.yml > config.yml > env > registry > code default` in every
mode.

### Embedding identity

`EMBEDDING_MODEL` and the embedding endpoint keys define the vector space of a
collection that already has an index:

- A live run uses the registry value, over project config and environment.
- A declared value that differs prints a drift warning, and the run continues on
  the indexed model. Declared means the project config, or the shell environment
  of a CLI index run. An MCP server's spawn environment is the server's default
  for every project, so it is held back silently:

  ```text
  declared model X (config.yml), index built with Y — Run: tea-rags index-codebase --project <alias> --force
  ```

- Endpoints declared for a model the index does not use are dropped with it.
- Only a rebuild applies the declared model; the alias switch then rewrites the
  stamp.

`EmbeddingModelGuard` is unchanged: it still refuses to embed with a model that
differs from the one the vectors came from, and no drift warning replaces its
error or triggers a reindex on its own. `tea-rags index-codebase --json` reports
every drift in an `envDrift` array (`[]` when there is none).

## `tea-rags init`

```bash
tea-rags init [--project <alias> | <path>] [--force] [--json]
```

`init` resolves the project's env (the registry stamp when the project is
registered, else the current environment) and writes `.tea-rags/` from it:

- `config.yml` with the index-shaping and identity keys (model, chunking, git
  windows, codegraph policy);
- `config.local.yml` with the backend keys. `EMBEDDING_MODEL` stays in
  `config.yml` even though it is a backend setting: the model defines the vector
  space, and the whole team must share it;
- `collections.yml` as a commented example.

Existing files are never overwritten without `--force`. The output lists every
file written or skipped.

## Ignore layer order

`.tea-rags/.contextignore` and `.tea-rags/.contextignore.local` join the ignore
sources described in [Ignoring Files](/usage/ignoring-files). Lowest precedence
first:

1. built-in patterns and language contributions;
2. git global excludes and `$GIT_DIR/info/exclude`;
3. root `.gitignore`, `.dockerignore`, `.npmignore`, `.contextignore`,
   `.contextignore.local`;
4. **`.tea-rags/.contextignore`, `.tea-rags/.contextignore.local`**, so they can
   re-include with `!` what a root file excluded;
5. the `ignorePatterns` parameter and custom ignore patterns.

Ignore applies to the whole project: the chunker and the codegraph read the same
file set.
