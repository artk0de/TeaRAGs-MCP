---
title: Project Registry
sidebar_position: 7
---

# Project Registry

TeaRAGs keeps a **per-machine registry** of indexed projects at
`$TEA_RAGS_DATA_DIR/registry.json` (default `~/.tea-rags/registry.json`). The
registry stores two layers in one file:

- **Collection metadata** — auto-populated at the end of every indexing run:
  resolved `collectionName`, indexed path, embedding model and dimensions,
  Qdrant URL, `indexedAt` timestamp, tea-rags version, chunk count.
- **Project name** — an optional, user-controlled short alias. Once registered,
  the name resolves to the project's path and collection so MCP tools and CLI
  commands can reference the project by name instead of by `path` or
  `collection`.

The registry is **the source of truth for project path resolution**. The
fallback chain is:

```
collection > project > path
```

Passing none of the three is an error — the MCP server does not guess from
`cwd` (it has its own working directory unrelated to the client's). The CLI
defaults `--path` to `process.cwd()`.

## File Format

`registry.json` is a single JSON document:

```json
{
  "version": 1,
  "collections": {
    "code_8f42a1b3": {
      "path": "/Users/alice/projects/shop-backend",
      "name": "shop-backend",
      "embeddingModel": "Xenova/all-MiniLM-L6-v2",
      "embeddingDimensions": 384,
      "qdrantUrl": "http://localhost:6333",
      "indexedAt": "2026-05-12T14:21:08.231Z",
      "teaRagsVersion": "0.42.1",
      "chunksCount": 12345
    }
  }
}
```

**Key rules:**

- The entry key is the collection name (`code_<md5>[0..8]`), not the project
  name — see [Collections](./collections).
- `name` is unique across all entries. Attempting to register the same name to
  two projects throws `ProjectNameNotUniqueError`.
- `name` matches the regex `^[a-z0-9][a-z0-9_-]{0,63}$` (lowercase letters,
  digits, `-`, `_`; max 64 chars). Safe to use as a CLI argument and path
  fragment.
- `name` is **sticky** across reindex — re-indexing a project preserves its
  registered name while overwriting all other fields.
- Writes are atomic (write to `.tmp.<pid>`, then rename), and one process
  writes at a time: every read-merge-write holds `registry.json.lock`, so
  parallel tea-rags processes never lose each other's entries. A writer waits
  up to 2 s for its turn. A lock left by a crashed process is taken over. A
  compare-and-swap (CAS) check with 5 attempts still guards against older
  versions that do not know the lock. When either budget runs out, the write
  throws `RegistryConcurrencyError` (`INFRA_REGISTRY_CONCURRENCY`).
- The long-lived MCP server installs a directory-level `fs.watch` on
  `$TEA_RAGS_DATA_DIR` so external writes (an indexing run from a parallel
  CLI process, `tea-rags projects register` from a shell, `tea-rags doctor
  --recover-registry`) invalidate the in-memory cache without an MCP
  reconnect.

### Loading and migrations

`loadRegistryFile` reads `registry.json` through a small migration framework:

- A missing file is fine — the in-memory map starts empty and gets written
  on first `register_project`.
- For `version: 1` (current), the file is loaded as-is.
- For older `version` values, the file is passed through
  `KNOWN_MIGRATIONS[version]` if a transformer is registered. The reserved
  framework is in place; no migrations are registered yet because v1 is the
  initial schema.
- A separate, finer-grained `revision` field on the same `version: 1` file
  drives a one-time **data** migration: every env pin whose value equals the
  current code default for its key (and any
  `TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES=10000` pin left over from before it
  defaulted to `5000`) is dropped, once, on first load. Before this, every
  index run pinned its FULL resolved env — every code default materialized —
  so an entry froze the defaults of the release that first indexed it and a
  later default change reached no project that had already been indexed.
  Non-default pins and keys outside the default snapshot (backend URLs, etc.)
  are kept unchanged. One line per affected project reports which keys were
  dropped.
- Any other case (JSON parse failure, malformed shape, unsupported version)
  is treated as **corruption**: the bad file is renamed to
  `registry.json.corrupt-<ISO>.bak` so it is recoverable by hand, and
  `RegistryFileCorruptedError` (`INFRA_REGISTRY_FILE_CORRUPTED`) is thrown.
  The next boot sees no file and starts with an empty map; in this state
  `tea-rags doctor --recover-registry` can repopulate stubs directly from
  Qdrant (see [Doctor and Recovery](#doctor-and-recovery)).

## MCP Tools

### `register_project`

Associate a short alias with an absolute project path.

| Parameter | Type     | Required | Description                                                       |
| --------- | -------- | -------- | ----------------------------------------------------------------- |
| `path`    | `string` | yes      | Absolute path to project root                                     |
| `name`    | `string` | yes      | Short alias, regex `^[a-z0-9][a-z0-9_-]{0,63}$` (max 64 chars) |

**Returns:**

```json
{
  "collectionName": "code_8f42a1b3",
  "alreadyIndexed": true
}
```

- `collectionName` — collection the alias now points at: the collection of the
  registry entry that already claims `path` (e.g. after a relocation), else the
  one derived deterministically from `path`.
- `alreadyIndexed` — `true` if the underlying collection already contains
  chunks. `false` for fresh registrations on never-indexed paths.

**Example:**

```json
{
  "path": "/Users/alice/projects/shop-backend",
  "name": "shop-backend"
}
```

**Errors** (`InputValidationError` subclasses, HTTP 400 unless noted):

- `ProjectNameInvalidError` (`INPUT_PROJECT_NAME_INVALID`) — name empty,
  longer than 64 chars, or fails the regex.
- `PathDoesNotExistError` (`INPUT_PATH_NOT_EXISTS`) — `path` does not exist
  on disk.
- `ProjectNameNotUniqueError` (`INPUT_PROJECT_NAME_NOT_UNIQUE`) — another
  entry already owns this name. The infra layer raises
  `RegistryNameConflictError` (`INFRA_REGISTRY_NAME_CONFLICT`) as a
  defensive backstop if a caller bypasses the api-layer pre-check.
- `ProjectPathAlreadyRegisteredError` (`INPUT_PROJECT_PATH_ALREADY_REGISTERED`,
  HTTP 409) — the name belongs to a stale entry (its path is gone) and
  re-pointing it at `path` would give a directory that another entry already
  claims a second entry. Use that entry's alias, or unregister it first.

### `list_projects`

Read-only. Without parameters it lists every registered project as a **compact
row**: `name`, `path`, `collectionName`, `chunksCount`, `indexedAt`,
`codegraphEnabled`, `worktreeOf` and `parent` — enough to find an alias and its
path. With `project` it returns that one entry's **full record** (env pins,
language versions, auto-update, and the rest); an alias no entry carries answers
an empty result with `unknownProject` and the nearest aliases instead of
throwing.

| Parameter    | Type     | Required | Description                                                                                     |
| ------------ | -------- | -------- | ----------------------------------------------------------------------------------------------- |
| `project`    | `string` | no       | Alias of one project — returns its full record, plus a catalog of its sub-collections if any    |
| `collection` | `string` | no       | A sub-collection of `project` (`main` = the project's own index) — returns that collection's card. Requires `project` |

When groups exist, the unfiltered answer also carries `groups` (group name →
member aliases).

**Returns** (full record shape, as returned with `project`; the default listing
carries only the compact fields above):

```json
{
  "projects": [
    {
      "collectionName": "code_8f42a1b3",
      "name": "shop-backend",
      "path": "/Users/alice/projects/shop-backend",
      "embeddingModel": "Xenova/all-MiniLM-L6-v2",
      "embeddingDimensions": 384,
      "qdrantUrl": "http://localhost:6333",
      "indexedAt": "2026-05-12T14:21:08.231Z",
      "teaRagsVersion": "0.42.1",
      "chunksCount": 12345
    }
  ]
}
```

Entries without a registered `name` show `name: null`.

### `unregister_project`

Remove a registry entry by name or by path — pass exactly one. **Idempotent**
— returns `removed: false` when the project was not registered. Does **not**
delete the underlying Qdrant collection or any indexed chunks.

| Parameter | Type     | Required        | Description                                                                              |
| --------- | -------- | --------------- | ---------------------------------------------------------------------------------------- |
| `name`    | `string` | one of the two  | Project name to remove                                                                   |
| `path`    | `string` | one of the two  | Project root it was registered at. Reaches projects indexed by path that have no name    |

Passing both, or neither, is rejected with `INPUT_INVALID_PARAMETER` /
`INPUT_MISSING_ARGUMENT`.

**Returns:**

```json
{ "removed": true }
```

The MCP `unregister_project` tool has **no** `purge` parameter — destructive
removal of the Qdrant collection is exposed only via the CLI
(`tea-rags projects unregister --name <alias> --purge`, see
[CLI Commands](#cli-commands)). The CLI `--purge` also works after an MCP
`unregister_project`, addressed by `--path <root>` or `--collection <code_hash>`.
From an MCP client, follow `unregister_project` with `clear_index` or
`delete_collection` to remove the chunks.

## The `project` parameter on other tools

Once a project is registered, the alias can be passed as `project` to any
project-aware tool instead of `path` or `collection`. Resolution priority is
strict: `collection > project > path`. Passing several is allowed; the first
non-empty one wins.

```json
{ "project": "shop-backend", "query": "payment retry" }
```

Resolves through the registry to the project's collection and path, then runs
the query exactly as if `path` had been supplied.

If `project` does not exist in the registry the call throws
`ProjectNotRegisteredError` (`INPUT_PROJECT_NOT_REGISTERED`). If the entry
exists but its `path` is an empty string — the shape produced by
`tea-rags doctor --recover-registry` for a Qdrant collection that has no
matching directory yet — the call throws `ProjectPathMissingError`
(`INPUT_PROJECT_PATH_MISSING`), with a hint telling the user to run
`tea-rags projects register --path <dir> --name <alias>` to fill the path
back in.

:::note Long-lived MCP sessions
The MCP server watches `$TEA_RAGS_DATA_DIR` with `fs.watch` at the
directory level, so registry changes made by external CLI invocations
(`tea-rags projects register`, `tea-rags projects unregister`,
`tea-rags doctor --recover-registry`) become visible to in-flight tool
calls without an MCP reconnect. The directory-level watch survives the
atomic `.tmp.<pid>` -> rename cycle that a file-level watch would miss.
:::

## Sub-collections, federated search and groups

A project can hold sub-collections declared in `.tea-rags/collections.yml` (see
[Project config](/config/project-config-dir)). The tools below address them.

### Addressing sub-collections

Pass `project` (or `path`) together with `collection: "<name>"`:

| `collection` value       | Meaning                                                    |
| ------------------------ | ---------------------------------------------------------- |
| `"main"`                 | the project's parent collection                            |
| `"agent-docs"`           | the declared child named `agent-docs`                      |
| `["main", "agent-docs"]` | a list: those collections, searched together               |
| `"*"`                    | the parent plus every registered child except `recipes`    |

```json
{ "project": "shop-backend", "collection": ["main", "agent-docs"], "query": "retry policy" }
```

`group: "<name>"` searches a [group](#groups) instead. Without `collection` it
targets each member's `main`; with names it targets those names in every member
and skips members that lack one. `group` excludes `project` and `path`. On the
federated tools `project` and `path` can also be lists; see
[ad-hoc groups](#ad-hoc-groups-project-or-path-as-a-list).

An unknown name throws `UnknownSubCollectionError`, listing `main` and the
registered child names. A list or `*` without `project`, `path` or `group`
throws `InvalidParameterError`.

`collection` alone, with no `project`, `path` or `group`, is still a raw Qdrant
collection name, unchanged. Next to a project, a raw `collectionName` of the
parent or of one of its children is accepted unchanged, so existing calls keep
working.

| Accepts a list, `*` or `group`                                                  | Accepts one collection only                                            |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `semantic_search`, `hybrid_search`, `find_symbol`, `index_codebase`, `get_index_status` | graph tools (`get_callers`, `get_callees`, `trace_path`, ...), `rank_chunks`, `find_similar` |

A list or `*` on a single-collection tool throws an `InvalidParameterError`
naming the limitation. Those tools still take `project + collection: "<child>"`.
On `index_codebase` a list indexes only those collections (`main` in the list
runs the parent); on `get_index_status` a name or list scopes the
`## Collections` block.

### Federated search

A request with several targets runs once per target and merges the lists.

1. **Pruning by type.** Targets whose declared type cannot satisfy the request
   are skipped. Rows apply in order and the first match wins:

   | Request                                 | Targets kept            |
   | --------------------------------------- | ----------------------- |
   | `testFile: "only"`                      | `tests`, `code`         |
   | `documentation: "only"`                 | `docs`, `other`         |
   | production filter (`production` preset) | `code`, `config`        |
   | none of the above                       | all                     |

   A target named explicitly in a `collection` list is never pruned, and
   neither is `main`: it is the remainder and can hold any content kind.
   Other implicit targets (`*`, `group`) can be.

2. **Per-target pipeline.** Each kept target runs the normal search with its own
   collection stats, so adaptive bounds, percentiles and rerank signals are
   computed per collection. The query is embedded once per embedding identity,
   not once per target. Targets run serially.

3. **Reciprocal rank fusion.** Rows merge by `score = Σ 1 / (60 + rank)`, with
   `rank` the 1-based position in each target's list. Raw scores are never
   compared across collections. The reported `score` is the fused score.

4. **Dedup.** Rows with the same `relativePath` and overlapping line ranges
   collapse into one. The row kept is the best-ranked of the group, its fused
   score is the sum of the collapsed contributions, and `collections: [...]`
   names every source collection. Adjacent ranges (lines 1-10 and 11-20) do
   not collapse.

5. **Limit.** `limit` applies to the merged list, not per target.

Each row carries `project`, `collection` and `collections`. The response adds
two top-level fields:

- `skipped`: targets pruned by type, each with its reason (`testFile=only`,
  `documentation=only` or `production filter`);
- `degraded`: targets that failed, each with the original error `code` and
  `message` (for example an embedding-model mismatch or a missing collection).
  The remaining targets still answer. If every target fails, the first error is
  thrown.

### Groups

A group is a named list of registered project aliases, stored in the registry
so a search can span several repositories.

- `register_group(name, projects[])` creates or overwrites a group. The name
  follows the project-alias rule. Every member must be a registered parent
  project; an unknown member throws `ProjectNotRegisteredError` and nothing is
  written. An empty list throws `InvalidParameterError`. A group may share a
  name with a project alias.
- `unregister_group(name)` removes it and reports whether it existed.
- `list_projects` without `project` appends `groups` (and renders
  `Groups: <name> → a, b`).
- `tea-rags projects groups` lists them from the shell (see
  [below](#tea-rags-projects-groups)).

A member alias that is no longer registered shows up in `degraded` with code
`PROJECT_NOT_REGISTERED`; the other members still answer.

### Ad-hoc groups: `project` or `path` as a list

`semantic_search`, `hybrid_search` and `find_symbol` also take `project` as a
list of aliases, or `path` as a list of working trees. This works like a group
that you never register:

```json
{ "project": ["shop-backend", "shop-frontend"], "query": "checkout total" }
```

```json
{ "path": ["/src/shop-backend", "/src/wt/shop-frontend-fix"], "query": "checkout total" }
```

| Param            | Each element resolves to                                                                                    | Each target reads                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `project: [...]` | the registered alias                                                                                        | the project's registered root     |
| `path: [...]`    | the index that path alone would address (an unregistered linked worktree reads its repository's index)     | that path, as its working tree    |

`collection` combines with either list the way it combines with `group`.
Without it, each project's `main` is searched. `*` searches main plus every
child of each project. With names, each project that declares a name is
searched for it, and a project that does not declare it is skipped.

Rules:

- A list of one element behaves exactly like the scalar.
- A `project` list excludes `path`. A `path` list takes at most one `project`:
  with it, every path is a working tree of that project (its index, each tree's
  uncommitted edits); without it, each path resolves its own project. `group`
  excludes both.
- An unregistered alias in `project: [...]` throws `ProjectNotRegisteredError`
  (listing the registered aliases). A group member reports the same error in
  `degraded` instead. The list was typed in this call, so the call fails fast.
- A path in `path: [...]` that no registered project claims throws
  `InvalidParameterError` naming that path.
- The same project, collection and tree named twice is searched once.
- An empty list is refused. A list is explicit addressing, so the server's
  working directory is never added as an implicit `path`.
- `search_code`, `rank_chunks`, `find_similar` and the graph tools refuse a
  list and name the federated tools.

Use `group` for a set of projects you search together repeatedly; the name
documents the set and lives in the registry. Use `project: [...]` for a
one-off combination. Use `path: [...]` when the trees matter, for example two
worktrees whose uncommitted edits should be searched rather than the
registered checkouts.

## CLI Commands

The same operations are available from the shell, useful in scripts and CI.

All project-registry operations live under the `tea-rags projects` command
group. Running `tea-rags projects` with no subcommand is equivalent to
`tea-rags projects list`.

### `tea-rags projects register`

```bash
tea-rags projects register --path /Users/alice/projects/shop-backend --name shop-backend
```

Both `--path` and `--name` are required. On success prints
`Registered '<name>' -> <collectionName>` (and `(already indexed)` when the
collection already had chunks).

`--env KEY=VALUE` (repeatable) stores per-project env with the alias, the same
env `tea-rags projects set-env` edits (below). The env is validated before
anything is written, so a rejected key registers nothing:

```bash
tea-rags projects register --path /src/shop-backend --name shop-backend \
  --env CODEGRAPH_ENABLED=true --env INGEST_CHUNK_SIZE=2500
```

### `tea-rags projects set-env` / `unset-env`

```bash
tea-rags projects set-env --name shop-backend CODEGRAPH_ENABLED=true TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS=24
# Set env of 'shop-backend': CODEGRAPH_ENABLED=true TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS=24
tea-rags projects unset-env --name shop-backend TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS
```

Every index run of a project replays the env its registry entry stores, with
the run-mode precedence described in
[Project config](/config/project-config-dir): a live run (incremental,
auto-update, `--force-enrichments`) reads `config.yml > registry > code
default`, a rebuild (first index, `--force`) reads
`config.yml > env > registry > code default`. These two commands
edit that stored env as configuration, without running an index. The change
applies from the project's next index run. A key that shapes the indexed data
(chunking, history windows, codegraph) reaches existing chunks only through the
matching reindex.

- **Accepted keys** are the ones an index run reads per project: the canonical
  names and their deprecated spellings. A deprecated spelling is stored under its
  canonical name, and any other spelling of the same key is dropped. An unknown
  key fails with `INPUT_PROJECT_ENV_KEY_UNKNOWN`. Secrets (API keys) and
  server/process settings are never stored per project.
- **Values** are checked against the same config schema the index run parses
  them with (`INGEST_CHUNK_SIZE=abc` or `GIT_ADAPTER=cli` fails with
  `INPUT_INVALID_PARAMETER`). An empty value is rejected; use `unset-env` to go
  back to the default.
- **`CODEGRAPH_ENABLED`, `EMBEDDING_BASE_URL`, `EMBEDDING_FALLBACK_URL`** are
  stored in their dedicated entry fields (`codegraphEnabled`,
  `embeddingBaseUrl`, `embeddingFallbackUrl`), which is where replay reads them.
- **`EMBEDDING_MODEL` and `QDRANT_URL`** are refused. They record what the
  existing index was built with and where it lives, so only the index run
  writes them. To change either, re-index with the variable exported.
- `unset-env` takes any spelling and removes every spelling of that key.

An ambient variable beats the stored value of an index-shaping key only in a
rebuild run (`--force`, first index); a live run keeps the stored value. Runtime
settings (endpoints, pool and batch sizes) follow the environment in every mode,
including under the long-lived MCP server.

An index run only pins env keys its own environment set **explicitly** — not
the whole resolved snapshot with every code default filled in. A key the run
left to its default is not pinned, so a later change to that default reaches
the project on its next index run instead of staying frozen at whatever the
first index happened to ship with. Separately, indexing a genuinely **new**
project no longer borrows the full env of whatever project was indexed most
recently: the seed narrows to the backend keys (`EMBEDDING_*`, `OLLAMA_*`,
`QDRANT_*`) that make a fresh index reach the same embedding service and
Qdrant instance, never another repository's git windows, chunking, test paths
or codegraph policy. The project's own path and a sibling git worktree of the
same repository still replay their own full env.

### `tea-rags projects list`

```bash
tea-rags projects list
# (no projects registered)         # when empty
# shop-backend  code_8f42a1b3  /Users/alice/projects/shop-backend
```

Add `--json` for a machine-readable dump of the full registry entries. `tea-rags
projects` (no subcommand) is an alias for `tea-rags projects list`.

### `tea-rags project exist`

A **scriptable membership check** — answers "is this path or alias a registered
project?" via the exit code, with no human-formatted output by default. Note the
**singular** `project` (this query command) versus the plural `projects` command
group above.

```bash
tea-rags project exist --path /path/to/repo     # exit 0 = registered, 1 = not
tea-rags project exist --name shop-backend       # check by alias instead
tea-rags project exist --path /path/to/repo --print-name   # also print the alias on match
tea-rags project exist --path /path/to/repo --json         # {"exists":true,"name":"shop-backend"}
```

Exactly one of `--path` or `--name` is required. The command is built for hooks
and CI: the [auto-reindex hook](/agent-integration/index-freshness) uses
`tea-rags project exist --path <dir> --print-name` to resolve a commit directory
to its collection (and to skip directories that are not registered projects).

### `tea-rags projects info`

```bash
tea-rags projects info --name shop-backend
# name:                shop-backend
# collectionName:      code_8f42a1b3
# path:                /Users/alice/projects/shop-backend
# qdrantUrl:           http://127.0.0.1:6333
# embeddingModel:      unclemusclez/jina-embeddings-v2-base-code:latest
# embeddingDimensions: 768
# chunksCount:         3832
# indexedAt:           2026-05-13T01:15:45.019Z
# teaRagsVersion:      1.24.0
# codegraphEnabled:    true
# env:
#                      INGEST_CHUNK_SIZE=2500
#                      TRAJECTORY_GIT_ENABLED=true
```

`embeddingBaseUrl`, `embeddingFallbackUrl` and `codegraphEnabled` appear when
the entry has them. The `env:` block lists the stored per-project env, one
`KEY=VALUE` per line. After an index run it holds the run's full effective env,
defaults included. Add `--json` for a machine-readable single-entry dump. Exits 1 with
`'<name>' was not registered` on stderr when the name is unknown.

**Realpath divergence and missing paths.** `projects info` calls
`realpathSync(entry.path)` and renders the result on a dedicated line when
the live filesystem disagrees with the stored value:

| Situation                                                    | Text-mode output                                                                                     | JSON output                                              |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Stored `path` resolves to itself                             | (no `realpath` line)                                                                                 | no `realpath` field                                      |
| Stored `path` resolves to a different absolute path (symlink retargeted, mount moved) | `realpath:` line with the resolved path plus a hint to re-register | `realpath` field set to the resolved path                |
| Stored `path` is gone from disk entirely                     | `realpath:            (missing on disk)`                                                             | no `realpath` field (sentinel is render-only)            |

When `indexedAt` is missing (e.g. a recovered registry stub from
`tea-rags doctor --recover-registry` where Qdrant had no indexing marker),
text mode renders `(never)`. The earlier behaviour of synthesising
`indexedAt = new Date()` during enrichment has been removed — an empty
field stays empty.

### `tea-rags projects unregister`

```bash
tea-rags projects unregister --name shop-backend
# Removed 'shop-backend' from registry. Note: Qdrant collection 'code_8f42a1b3' is still present.
# Run 'tea-rags projects unregister --path /src/shop-backend --purge' to remove it.
```

Address the project by `--name <alias>`, by `--path <project root>`, or by
`--collection <code_hash>` — exactly one. `index-codebase <path>` registers a
project **without** a name, so `--path` reaches such an entry; the path is
resolved the same way registration resolves it (trailing slash, `..`, and
symlinked spellings all match). A nameless entry is named by its path in the
output.

By default it touches only the registry — the underlying Qdrant collection (and
its indexed chunks) is preserved, and the message tells you how to remove it.
The hint never repeats `--name`: the name is gone once the entry is. It prints
`--path` when the path still derives the collection, and `--collection`
otherwise (an alias re-pointed at a new path, a worktree clone, a recovered stub
with no path). Following the hint works **after** the entry is gone: `--purge`
on an address no entry claims tears down the leftover footprint the path or
collection names:

```bash
tea-rags projects unregister --path /src/shop-backend --purge
# '/src/shop-backend' was already unregistered; purged its leftovers; deleted Qdrant collection 'code_8f42a1b3' (3832 chunks)
```

It never purges a collection that is still registered, or a `_vN` generation of
one. Idempotent: it exits 0 with `'<address>' was not registered` when no entry
matches and there is nothing to purge.

Pass `--purge` to also delete everything the collection owns on disk:

```bash
tea-rags projects unregister --name shop-backend --purge
# Removed 'shop-backend' from registry; deleted Qdrant collection 'code_8f42a1b3' (3832 chunks)
#   qdrant:    code_8f42a1b3_v1, code_8f42a1b3_v2
#   codegraph: code_8f42a1b3_v1, code_8f42a1b3_v2
#   cleared:   quarantine, snapshot, stats
#   kept:      project directory /src/shop-backend — the source tree is never touched
```

The name in the registry is an **alias**, and most of a project's state is
addressed by the versioned `code_<hash>_vN` name behind it. `--purge` resolves
both, so it removes:

| Artifact                                       | Where it lives                                |
| ---------------------------------------------- | --------------------------------------------- |
| Every Qdrant generation `code_<hash>_vN`       | Qdrant                                        |
| The alias itself                               | Qdrant                                        |
| Every codegraph database (plus `.wal` sidecar) | `~/.tea-rags/codegraph/<collection>_vN.duckdb` |
| The file-hash snapshot directory               | `~/.tea-rags/snapshots/<collection>/`         |
| The collection stats cache                     | `~/.tea-rags/snapshots/<collection>.stats.json` |
| The poison-pill quarantine file                | `~/.tea-rags/snapshots/<collection>.quarantine.json` |

A codegraph database whose Qdrant collection is already gone is reclaimed too —
those are the files that otherwise accumulate forever after an interrupted
force reindex.

Anything under `kept:` is left alone deliberately: the project directory, any
worktree clone derived from this project (each owns its own footprint, so remove
it with `tea-rags worktree remove <name>`), and the shared codegraph daemon,
which is never shut down because other projects may be using it.

Every step is best-effort. If one fails — server unreachable, a file held open —
the registry entry is **still removed**, the rest of the sweep still runs, and
the report names what survived so it can be retried:

```
Removed 'shop-backend' from registry; failed to delete Qdrant collection 'code_8f42a1b3_v2': <reason>
  qdrant:    code_8f42a1b3_v1
  cleared:   quarantine, snapshot, stats
  failed:    qdrant code_8f42a1b3_v2 — <reason>
```

For non-destructive inspection of Qdrant collections that no longer have a
registry entry, see [Doctor and Recovery](#doctor-and-recovery).

### `--project` flag on other commands

CLI commands that operate on a project accept `--project <name>` as a shortcut
that resolves `--path`, `--qdrant-url`, `--embedding-url`,
`--embedding-fallback-url` and `--model` from the registry entry.
Explicit flags always win — `--project` only fills in what was not passed.

```bash
tea-rags tune --project shop-backend
# resolves --path, --qdrant-url, --embedding-url, --embedding-fallback-url, --model from the registry entry
```

Resolution is performed by `applyProjectDefaults`, which throws typed
`InputValidationError` subclasses (it does not call `process.exit` itself —
the CLI command wraps the call and prints `message + Hint` to stderr):

- `ProjectNotRegisteredError` (`INPUT_PROJECT_NOT_REGISTERED`) — the alias
  is unknown. Stderr lists the available aliases (or `(none)`).
- `ProjectPathMissingError` (`INPUT_PROJECT_PATH_MISSING`) — the alias
  exists but its `path` is empty (recovered stub). The hint tells the user
  to run `tea-rags projects register --path <dir> --name <alias>`.

Empty-string `embeddingModel` / `embeddingBaseUrl` / `embeddingFallbackUrl`
values on a recovered stub are coerced to `undefined` before
nullish-coalesce, so downstream commands fall
through to their own defaults instead of being poisoned with `""`.

### Shell completion

`tea-rags` ships with tab-completion that suggests registered project aliases
for `--project <TAB>`, `tea-rags projects info --name <TAB>`, and
`tea-rags projects unregister --name <TAB>`. The `register` subcommand
deliberately does NOT complete `--name` — there the value is a new alias the
user is inventing.

| Shell | Install |
| ----- | ------- |
| **fish** | Auto-installed by `postinstall` when fish is detected on `PATH`. Re-runs on every package update. Manual cleanup: `rm ~/.config/fish/completions/tea-rags.fish` |
| **bash** | `tea-rags completion >> ~/.bashrc` (one-time) |
| **zsh** | `tea-rags completion >> ~/.zshrc` (one-time) |

For bash/zsh, `source` the rc file (or open a new shell) after installing.
Fish auto-discovers completions from `~/.config/fish/completions/` — no rc
edit needed.

After indexing and registering a project, `--project ` followed by TAB will
autocomplete with the alias names from `~/.tea-rags/registry.json`.

## Doctor and Recovery

The `tea-rags doctor` command is a read-only health summary plus an
opt-in recovery path that rebuilds the registry from live Qdrant state. It
is a CLI-only command — there is no MCP equivalent, by design (destructive
or repair operations should never be one MCP call away).

### `tea-rags doctor`

```bash
tea-rags doctor
# [OK]   Qdrant: http://127.0.0.1:6333
# [OK]   Embeddings (ollama): http://127.0.0.1:11434
# [OK]   Registry: 3 project(s)
# [WARN] Registry: 2 orphan collection(s) — run 'tea-rags doctor --recover-registry' or 'tea-rags projects orphans' to inspect
```

The summary lines are:

| Line          | Meaning                                                                                                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Qdrant`      | URL the same bootstrap path as the MCP server resolves to (embedded daemon socket or `QDRANT_URL`). `[OK]` / `[FAIL]` reflects the `checkHealth` probe.                |
| `Embeddings`  | Provider name (`ollama`, `onnx`, `openai`, ...), base URL where applicable, and reachability via the provider's own `checkHealth`.                                     |
| `Registry`    | Count of registered projects. A `[WARN]` line follows per finding: entries whose directory is gone ([`projects prune`](#tea-rags-projects-prune)), and orphan collections (defined below). |

Add `--json` for a machine-readable dump:

```json
{
  "qdrant":     { "url": "http://127.0.0.1:6333", "reachable": true },
  "embeddings": { "provider": "ollama", "url": "http://127.0.0.1:11434", "reachable": true },
  "registry":   { "projectCount": 3, "orphanCount": 2, "staleCount": 1 }
}
```

The `[FAIL]` lines never crash doctor — the command is read-only and a
failed probe is a legitimate finding. Doctor never spawns the embedded
Qdrant daemon (connection refused is a real symptom worth reporting).

### `tea-rags doctor --recover-registry`

When the registry has been wiped, corrupted, or you've moved
`registry.json` between machines, this flag repopulates entries from live
Qdrant state. Doctor calls `ProjectRegistryOps.recoverFromQdrant`, which
walks `listCollections()` and inserts a registry entry for every Qdrant
collection that does not already have one. A collection a live indexing run is
still building (a force reindex's `_v<N>` before the alias flips) is skipped —
it belongs to that run, not to a project to recover.

```bash
tea-rags doctor --recover-registry
# [OK]   Qdrant: http://127.0.0.1:6333
# [OK]   Embeddings (ollama): http://127.0.0.1:11434
# [OK]   Registry: 5 project(s)
# [OK]   Recovered 2 entry/entries from Qdrant; paths are empty — re-register them with 'tea-rags projects register --path <dir> --name <alias>' to enable alias resolution.
```

**Recovered entries have `path: ""`.** Qdrant stores the collection name,
the chunk count, and the indexing metadata, but it does not store the
original filesystem path. Recovered stubs are fully usable for direct
`collection` operations (`semantic_search` with `collection: code_…`), but
attempting to use them as an `--project <alias>` shortcut throws
`ProjectPathMissingError` until the user re-registers with the real path.

The recovered set is also visible in the JSON output as a `recovery`
field, useful for scripts:

```json
{
  ...,
  "recovery": { "recovered": 2 }
}
```

### `tea-rags doctor --sweep-workers`

`tea-rags index-codebase` hands the actual indexing to a detached worker
process. When the foreground CLI is killed before it hands the worker off, the
worker normally notices and exits with its children. A worker that did not —
one from an older build, or one wedged past reacting — keeps holding the
collection, and every later run on it is refused with
`INGEST_INDEXING_IN_PROGRESS`. This flag finds and stops such workers.

```bash
tea-rags doctor --sweep-workers
# [KILL] pid 51136 orphaned — supervisor 51120 died before handing it off; stopped · /Users/me/project
# [WARN] pid 48211 stalled — no progress for 42m; re-run with --include-stalled to stop it · /Users/me/other
# [OK]   pid 47001 gone — stale record removed
# Swept 3 worker record(s): 1 stopped, 1 stale record(s) removed.
```

Each worker registers itself under `~/.tea-rags/workers/` while it runs. The
sweep stops a process only when it can prove the pid is still that worker —
its command line is an `index-codebase` worker that started when the record
says — and its CLI is gone. A pid now held by some other process only loses
its stale record; it is never signalled. Stopping sends `SIGTERM`, then
`SIGKILL`, to the worker's own process group, which holds its `git` and
chunker children and none of the shared daemons.

| Verdict    | Meaning                                                                | Action                              |
| ---------- | ---------------------------------------------------------------------- | ----------------------------------- |
| `attached` | Its CLI is still running.                                              | Kept                                |
| `detached` | Handed off to finish enrichment in the background, still progressing. | Kept                                |
| `orphaned` | Its CLI died before handing it off.                                    | Stopped                             |
| `stalled`  | Handed off, but no progress for 30 minutes.                            | Kept; stopped with `--include-stalled` |
| `unverified` | An `index-codebase` worker holds the pid, but `ps` gave a start time the sweep could not read, so it cannot prove this is the worker that registered. | Kept, record and process |
| `gone`     | No such worker any more.                                               | Record removed                      |

`--include-stalled` is opt-in because a long daemon-side phase (cycles and
PageRank on a large graph) reports no progress either. `--dry-run` reports
what would be stopped without stopping or removing anything, and `--json`
emits one entry per worker. Not available on Windows. `npm run build` runs the
same sweep, limited to orphaned workers of the checkout it rebuilds.

### `tea-rags projects orphans`

Read-only listing of Qdrant collections that have no registry entry. This
is the inspection counterpart to `doctor --recover-registry`:

```bash
tea-rags projects orphans
# COLLECTION       CHUNKS
# code_a1b2c3d4      4.2k
# code_55667788       931
```

The text output is an aligned table with compact chunk counts, colored on a
terminal (`NO_COLOR` turns it off). Add `--json` for a machine-readable list
of `{ collectionName, chunksCount }` records with exact counts — script
against that, not the table.

**Alias-aware.** Qdrant's zero-downtime reindex builds versioned physical
collections (e.g. `code_8b243ffe_v2`) that are pointed to by an alias
(`code_8b243ffe`). The orphan listing subtracts the alias targets from
`listCollections()` so a live backing collection never appears as orphan
data the user might be tempted to delete. The same filter is applied to
the `orphanCount` reported by `tea-rags doctor` — the two views agree.

### `tea-rags projects groups`

Read-only listing of the [project groups](#groups), one line per group, sorted
by name. A member alias no registered project carries is marked, because
unregistering a project never rewrites a group:

```bash
tea-rags projects groups
# backend: api, billing
# stack: api, gone (not registered)
```

Add `--json` for the `{ "<group>": ["<alias>", ...] }` map `list_projects`
returns (`{}` when there are none). `tea-rags projects list --json` keeps
answering a bare array of entries; groups are never folded into it.

### `tea-rags projects prune`

The inverse of `orphans`: registry entries whose project directory is gone
from disk. They accumulate on their own — a removed worktree, a deleted test
fixture, a checkout moved to another machine — and each one may still own a
Qdrant collection and a codegraph database.

By default the command is a **dry run**. It prints one line per stale entry
(`<collectionName>\t<alias>\t<path>\t<chunks>\t<what happens to it>`) and
changes nothing:

```bash
tea-rags projects prune
# code_a1b2c3d4    (no alias)    /tmp/fixture-42          1234    would remove
# code_55667788    moved         /old/worktree              57    kept — re-register the alias at its new path, or run 'tea-rags projects unregister --name moved --purge'
# Dry run — nothing removed. Re-run 'tea-rags projects prune --purge' to remove 1 prunable entry and the Qdrant/codegraph footprint behind it.
```

**A NAMED stale entry is never removed.** `register` re-points an alias at its
new path the moment the alias is registered there, and the index behind it
survives the move — so removing it would be the destructive answer to a
recoverable situation. Only entries that never got an alias are swept: nothing
addresses them again. Each kept entry prints the route back:

| Kept entry        | Hint                                                                |
| ----------------- | ------------------------------------------------------------------- |
| Plain alias       | re-register it at the new path, or `projects unregister --purge` it |
| Worktree clone    | `tea-rags worktree remove <worktreeName> --force`                   |

The worktree clone gets its own route because `worktree remove` also drops the
git worktree admin entry in the source repo, which `unregister --purge` would
leave dangling.

`--purge` acts. For each prunable entry it tears down the **whole footprint
first** — every Qdrant generation, every codegraph DuckDB generation, the
snapshot, the stats cache, the quarantine file — and removes the registry entry
only when that came back clean:

```bash
tea-rags projects prune --purge
# code_a1b2c3d4    (no alias)    /tmp/fixture-42     1234    removed
# code_99887766    (no alias)    /tmp/fixture-43       88    kept — purge failed: qdrant code_99887766 — ECONNREFUSED
# code_55667788    moved         /old/worktree         57    kept — re-register the alias at its new path, or run 'tea-rags projects unregister --name moved --purge'
# Removed 1 · kept 2 (1 purge failed)
```

A failed purge leaves the registry entry in place, because the entry is what
names the collection for the retry. One entry's failure never aborts the rest
of the sweep, and the command exits 0 either way — a stale entry is a finding,
not an error. When every attempted purge failed, the summary says so, which is
the usual shape of "Qdrant is not running".

`--json` works in both modes and emits `{ stale, removed, kept }`. Every entry
carries `prunable`, the verdict on whether the sweep may take it, so a script
never has to re-derive the rule:

```json
{
  "stale": [
    {
      "collectionName": "code_a1b2c3d4",
      "name": null,
      "path": "/tmp/fixture-42",
      "chunksCount": 1234,
      "indexedAt": "2026-09-01T00:00:00.000Z",
      "prunable": true
    }
  ],
  "removed": [],
  "kept": []
}
```

A dry run decides nothing, so it reports nothing as removed or kept — the
`prunable` flag is the preview. Under `--purge`, `removed` holds what went and
`kept` holds what stayed (named entries plus anything whose purge failed).

`tea-rags doctor` counts stale entries and points here:

```text
[WARN] Registry: 2 stale (missing directory) → tea-rags projects prune
```

### `tea-rags projects unregister --purge`

Documented in detail under [CLI Commands → projects
unregister](#tea-rags-projects-unregister); included here for the
recovery checklist. Combined with `tea-rags projects orphans` it gives a
two-step "find then remove" workflow for collections that should not
exist any more.

## Storage Location

The registry path follows the same convention as the rest of the per-machine
data:

```
$TEA_RAGS_DATA_DIR/registry.json
```

When `TEA_RAGS_DATA_DIR` is not set it defaults to `~/.tea-rags/`. See
[Configuration Variables → Data Directories](/config/environment-variables#data-directories)
for the full layout (`snapshots/`, `logs/`, `qdrant/`, `registry.json`).

## See Also

- [Collections](./collections) — how `collectionName` is derived from `path`
- [MCP Tools Atlas](./mcp-tools) — every project-aware tool accepts `project`
- [Configuration Variables](/config/environment-variables) — `TEA_RAGS_DATA_DIR`
  and data directory layout
