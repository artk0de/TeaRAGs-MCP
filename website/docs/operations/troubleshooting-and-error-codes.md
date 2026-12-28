---
title: Troubleshooting & Error Codes
sidebar_position: 3
---

# Troubleshooting & Error Codes

## Infrastructure Issues

| Issue                          | Error Code                             | Solution                                                                                                           |
| ------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Qdrant not running**         | `INFRA_QDRANT_UNAVAILABLE`             | Qdrant is built-in and starts automatically. If using external Qdrant: `docker compose up -d`, verify `QDRANT_URL` |
| **Qdrant operation timed out** | `INFRA_QDRANT_TIMEOUT`                 | Check Qdrant server load or increase timeout                                                                       |
| **Qdrant operation failed**    | `INFRA_QDRANT_OPERATION_FAILED`               | Check Qdrant logs for details                                                                                      |
| **Qdrant optimizer failed** (`get_index_status` / prime show `optimizer: error: …`) | — | Run the printed `tea-rags qdrant recover --project <alias>`: it re-applies the collection's current optimizer config (no value changes), which makes Qdrant 1.18+ recreate the optimizer and clear the error. No daemon restart, no reindex. |
| **Qdrant optimizer still failing after recover** | `INFRA_QDRANT_OPTIMIZER_ERROR_PERSISTS` | The cause is still live (disk space, memory, a corrupt segment). Check the Qdrant log, fix it, re-run the recover command; a full reindex builds a fresh collection. |
| **Qdrant unauthorized**        | —                                      | Set `QDRANT_API_KEY` environment variable for secured instances                                                    |
| **Ollama not running**         | `INFRA_OLLAMA_UNAVAILABLE`   | Verify with `curl http://localhost:11434`, start Ollama or run `docker compose up -d`                              |
| **Model missing**              | `INFRA_OLLAMA_MODEL_MISSING` | `ollama pull nomic-embed-text`                                                                                     |
| **ONNX model failed to load**  | `INFRA_ONNX_MODEL_LOAD_FAILED`         | Verify the model path exists and has correct permissions                                                           |
| **ONNX inference failed**      | `INFRA_ONNX_INFERENCE_FAILED`          | Check input dimensions and model compatibility                                                                     |
| **Rate limit errors (OpenAI)** | `INFRA_OPENAI_RATE_LIMIT`              | Adjust `EMBEDDING_MAX_REQUESTS_PER_MINUTE` to match your provider tier                                             |
| **Rate limit errors (Cohere)** | `INFRA_COHERE_RATE_LIMIT`              | Wait and retry, or adjust request rate                                                                             |
| **Rate limit errors (Voyage)** | `INFRA_VOYAGE_RATE_LIMIT`              | Wait and retry, or adjust request rate                                                                             |
| **API key errors**             | `INFRA_OPENAI_AUTH_FAILED`            | Verify correct API key in environment configuration                                                                |
| **Git CLI not found**          | `INFRA_GIT_CLI_NOT_FOUND`              | Install git                                                                                                        |
| **Git command timed out**      | `INFRA_GIT_CLI_TIMEOUT`                | The repository may be too large, or git is unresponsive                                                                                |
| **Alias operation failed**     | `INFRA_ALIAS_OPERATION`                | Check Qdrant server status and collection names                                                                    |
| **Embedded Qdrant is starting or recovering** | `INFRA_QDRANT_STARTING` / `INFRA_QDRANT_RECOVERING` | The daemon has not bound its port yet. Retry in 3-10 seconds after a fresh spawn; loading shards of a large collection can take 1-5 minutes. |
| **Collection is optimizing**   | `INFRA_QDRANT_OPTIMIZATION_IN_PROGRESS` | Wait 1-5 minutes and retry, or force-reindex to build a new collection in parallel                                |
| **Qdrant server too old**      | `INFRA_QDRANT_VERSION_TOO_OLD`         | Upgrade the external Qdrant, or unset `QDRANT_URL` to use the embedded daemon                                      |
| **Vector width does not match the collection** | `INFRA_QDRANT_VECTOR_DIMENSION_MISMATCH` | Point `EMBEDDING_MODEL` back at the model the index was built with, pin `EMBEDDING_DIMENSIONS`, or re-index from scratch |
| **Embedding model changed since indexing** | `INFRA_EMBEDDING_MODEL_MISMATCH` | Restore `EMBEDDING_MODEL` to the indexed model, or re-index with `forceReindex=true`                              |
| **Ollama embedding timed out** | `INFRA_OLLAMA_TIMEOUT`                 | Lower `EMBEDDING_BATCH_SIZE`; multi-text batches are already retried in halves                                     |
| **Chunk exceeds the model context** | `INFRA_OLLAMA_CONTEXT_OVERFLOW` / `INFRA_LLAMA_SERVER_CONTEXT_OVERFLOW` | Reduce `INGEST_CHUNK_SIZE` or use a model with a larger context (llama-server: start with `-b`/`-ub` at least the model context) |
| **llama-server not reachable** | `INFRA_LLAMA_SERVER_UNAVAILABLE`       | Start llama-server (`tea-rags llama-server command` prints the launch line) and verify `EMBEDDING_BASE_URL`        |
| **Codegraph daemon runs another build** | `INFRA_CODEGRAPH_DAEMON_STALE_BUILD` / `INFRA_CODEGRAPH_CLIENT_STALE_BUILD` / `INFRA_CODEGRAPH_DAEMON_BUILD_SKEW` | Reconnect the MCP server (`/mcp reconnect`) so the server and the daemon load one build |
| **Codegraph database locked**  | `INFRA_DUCKDB_OPEN_FAILED` / `INFRA_CODEGRAPH_DB_HELD_BY_FOREIGN_DAEMON` | DuckDB is single-writer per file: stop the other tea-rags session holding it, then retry |

## Indexing Issues

| Issue                          | Error Code                  | Solution                                                                   |
| ------------------------------ | --------------------------- | -------------------------------------------------------------------------- |
| **Codebase not indexed**       | `INGEST_NOT_INDEXED`        | Run `index_codebase` before `search_code`                                  |
| **Collection already exists**  | `INGEST_COLLECTION_EXISTS`  | Use `forceReindex=true` or delete the collection first                     |
| **Snapshot not found**         | `INGEST_SNAPSHOT_MISSING`   | Run `index_codebase` with `forceReindex: true` to rebuild the snapshot     |
| **Snapshot corrupted**         | `INGEST_SNAPSHOT_CORRUPTED` | Delete old snapshot and re-index with `forceReindex=true`                  |
| **Snapshot migration failed**  | `INGEST_MIGRATION_FAILED`   | Delete old snapshot and re-index                                           |
| **File skipped (quarantined)** | `INGEST_FILE_*`/`OVERSIZED` | Set aside + auto-retried - see [Quarantine](/operations/quarantine)        |
| **Slow indexing**              | —                           | Use Ollama (local) for faster indexing, or increase `EMBEDDING_BATCH_SIZE` |
| **Files not found**            | —                           | Check `.gitignore` and `.contextignore` patterns                           |
| **Out of memory during index** | —                           | Reduce `INGEST_CHUNK_SIZE` or `EMBEDDING_BATCH_SIZE`                       |
| **Refused as already in progress, but nothing is indexing** | `INGEST_INDEXING_IN_PROGRESS` | A killed `index-codebase` can leave its detached worker behind, still holding the collection. `tea-rags doctor --sweep-workers` stops workers whose CLI died before handing them off; `--dry-run` previews, `--include-stalled` also stops handed-off workers with no progress for 30 minutes. `npm run build` runs the same sweep for the checkout it rebuilds. |
| **A file skipped: chunker worker stopped answering** | `INGEST_WORKER_TIMEOUT` | A chunker worker took a file and did not answer within `CHUNKER_WORKER_TIMEOUT_MS` (default 120 s). Typical cause: a very large or minified file whose parse legitimately runs that long, or a tree-sitter native crash or deadlock. The hung worker is recycled and only that file is skipped — it is not quarantined, and the rest of the run continues. For a genuinely large file raise `CHUNKER_WORKER_TIMEOUT_MS` (`0` removes the bound); if an ordinary file hangs, report it together with the file. |
| **`--force-enrichments` stopped before rebuilding anything** | `INGEST_SEED_MARKER_UNREADABLE` | The recompute could not read the collection's indexing marker, so it cannot tell whether a worktree seed is still pending — and stamping over a pending seed would roll the new versions back on the next incremental. Typical cause: a transient Qdrant failure on that read — a 5xx, a timeout, or the embedded daemon still starting or recovering. Nothing was rebuilt or stamped: retry the same command once Qdrant answers. If it keeps failing, check that Qdrant is reachable and read its logs. |
| **Force reindex found no free collection version** | `INGEST_VERSION_CLAIM_FAILED` | A force reindex builds into the next free versioned collection (`<name>_vN`). It tried 16 consecutive versions and every one was held by a live indexing run. This is contention, not corruption: nothing was deleted. Wait for the runs in flight to finish and retry. If nothing is actually indexing, the markers are stale and age out within 10 minutes. |
| **Indexing refused: the build on disk changed** | `INGEST_PROCESS_BUILD_STALE` | The tea-rags build on disk was replaced (`npm run build`, `npm link`, `npm i -g`) after this server or CLI process started. The process still runs the old build, but the worker threads an index run starts would load the new one, and the two halves of the run would disagree — codegraph enrichment in particular would fail for every changed file. The run was refused before any work. Reconnect the MCP server (`/mcp reconnect`) or rerun the CLI command, then index again. Search and read tools are not affected. |
| **Indexing lock could not be read or written** | `INGEST_INDEXING_LOCK_UNAVAILABLE` | The collection's lock file under the data directory could not be created, read or updated, usually because of missing permissions or because the path is not a directory. A lock held by another run is `INGEST_INDEXING_IN_PROGRESS`, not this code. Check that `$TEA_RAGS_DATA_DIR` (default `~/.tea-rags`) is a writable directory. |
| **Indexing or reindexing failed with an unexpected error** | `INGEST_INDEXING_FAILED` / `INGEST_REINDEX_FAILED` | Any failure that is not already a structured TeaRAGs error gets wrapped into one of these: `INGEST_INDEXING_FAILED` for a full (or forced) index, `INGEST_REINDEX_FAILED` for an incremental one. The message carries the original error text. Read the server log (`DEBUG=1`) for the cause, then retry; `forceReindex=true` rebuilds from scratch. |
| **Reindex could not remove some deleted files** | `INGEST_PARTIAL_DELETION` | During an incremental reindex, the points of some deleted or changed files could not be removed from Qdrant. The error reports how many of the attempted files failed. Rerun the reindex to retry the deletions, or run `/tea-rags:force-reindex` for a full rebuild. |
| **Internal pipeline error** | `INGEST_PIPELINE_NOT_STARTED` / `INGEST_INVARIANT_VIOLATED` | A pipeline component was used before `start()` or after shutdown, or an internal ingest invariant broke. Neither is caused by your code or configuration. Report it as a bug with the error message; your agent can file it through the `tea-rags:report-issue` skill. |

## Explore Issues

| Issue                               | Error Code                      | Solution                                                                  |
| ----------------------------------- | ------------------------------- | ------------------------------------------------------------------------- |
| **Collection not found**            | `EXPLORE_COLLECTION_NOT_FOUND`  | Index the codebase first with `index_codebase`                            |
| **Collection or path not provided** | `INPUT_COLLECTION_NOT_PROVIDED` | Provide a `collection` name or a `path` to the codebase                   |
| **Hybrid search not enabled**       | `EXPLORE_HYBRID_NOT_ENABLED`    | Re-run `index_codebase` — hybrid is enabled by default and auto-migrates  |
| **Invalid query**                   | `EXPLORE_INVALID_QUERY`         | Fix query parameters                                                      |
| **Chunk ID not found**              | `EXPLORE_CHUNK_NOT_FOUND`       | Drop the symbolIds the message names and repeat; chunk IDs change on reindex, so run a new search for current ones          |
| **Unknown or empty filter preset**  | `EXPLORE_UNKNOWN_FILTER_PRESET` / `EXPLORE_EMPTY_FILTER_PRESET` | Use registered filter-preset names, comma-separated |
| **Invalid or unknown parameter**    | `INPUT_INVALID_PARAMETER` / `INPUT_MISSING_ARGUMENT` / `INPUT_UNKNOWN_RERANK_SIGNAL` | Check the parameter against the tool schema; the message names the offender |
| **Path inside an unindexed submodule** | `INPUT_PATH_IN_UNINDEXED_SUBMODULE` | Index the nested repository on its own, or address the superproject |
| **Search returns no results**       | —                               | Try broader queries, check if codebase is indexed with `get_index_status` |
| **Filter errors**                   | —                               | Ensure Qdrant filter format, check field names match metadata             |

## Trajectory Issues

| Issue                 | Error Code                       | Solution                            |
| --------------------- | -------------------------------- | ----------------------------------- |
| **Git blame failed**  | `TRAJECTORY_GIT_BLAME_FAILED`    | Ensure the file is tracked by git   |
| **Git log timed out** | `TRAJECTORY_GIT_LOG_TIMEOUT`     | Reduce scope or increase timeout    |
| **Git not available** | `TRAJECTORY_GIT_NOT_AVAILABLE`   | Ensure git is installed and in PATH |
| **File parse failed** | `TRAJECTORY_STATIC_PARSE_FAILED` | File may have syntax errors or use an unsupported language |
| **Codegraph resolve or metrics failed** | `TRAJECTORY_CODEGRAPH_RESOLVE_FAILED` / `TRAJECTORY_CODEGRAPH_METRICS_FAILED` / `TRAJECTORY_CODEGRAPH_CHECKPOINT_FAILED` | The graph stays consistent up to the last checkpoint; run `index_codebase` again |

## Project Registry Issues

| Issue                                                    | Error Code                       | Solution                                                                                                                                                                                                                                          |
| -------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`registry.json` corrupt or unsupported version**       | `INFRA_REGISTRY_FILE_CORRUPTED`  | The old file is preserved at `registry.json.corrupt-<ISO>.bak`; tea-rags continues with an empty in-memory map. Run `tea-rags doctor --recover-registry` to repopulate stubs from live Qdrant state.                                              |
| **Atomic write of `registry.json` failed**               | `INFRA_REGISTRY_WRITE_FAILED`    | Check disk space and write permissions on `$TEA_RAGS_DATA_DIR` (default `~/.tea-rags/`). Retry — non-fatal for indexing, the pipeline logs and continues.                                                                                         |
| **Registry write could not get its turn**                | `INFRA_REGISTRY_CONCURRENCY`     | Another writer kept `registry.json.lock` for over 2 s, or 5 CAS attempts with exponential backoff failed. Sustained contention from parallel tea-rags processes — check for runaway processes (`ps aux \| grep tea-rags`). Retrying usually resolves transient cases.                        |
| **Project name not unique (infra defensive check)**      | `INFRA_REGISTRY_NAME_CONFLICT`   | The user-facing surface is `INPUT_PROJECT_NAME_NOT_UNIQUE` (the api layer validates first); this infra-level error only fires when a caller bypasses the api. Choose a different name, or `tea-rags projects unregister --name <alias>` first.    |
| **Project alias has empty path (recovered stub)**        | `INPUT_PROJECT_PATH_MISSING`     | Registry entry exists for the alias but its `path` is empty — typical for stubs produced by `tea-rags doctor --recover-registry`. Re-register: `tea-rags projects register --path <dir> --name <alias>`.                                          |
| **Project alias unknown**                                | `INPUT_PROJECT_NOT_REGISTERED`   | The `--project` flag or MCP `project` parameter referenced a name not in the registry. Run `tea-rags projects list` to see registered aliases, or `tea-rags projects register --path <dir> --name <alias>` to add one.                            |

See **[Project Registry](/usage/advanced/project-registry)** for the full
guide, including the doctor command and orphan-collection workflows.

## Configuration Issues

| Issue                       | Error Code             | Solution                              |
| --------------------------- | ---------------------- | ------------------------------------- |
| **Invalid config value**    | `CONFIG_VALUE_INVALID` | Check expected values for the field   |
| **Required config missing** | `CONFIG_VALUE_MISSING` | Set the required environment variable |

---

## Update Check Issues

`tea-rags update` and the `## tea-rags package` section of `tea-rags prime` share the same update-check pipeline. Failures are non-fatal — they surface as exit codes or as an omitted prime section.

| Issue                                       | Symptom                                                                                 | Solution                                                                                                                                                                                                                                                  |
| ------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`tea-rags update` exits 1**               | `Couldn't check for updates (reason: network/timeout/malformed)`                        | Registry unreachable, DNS failure, or response not parseable. Retry; check `curl https://registry.npmjs.org/tea-rags/latest`. A 5-min negative cache is written so repeats are cheap.                                                                       |
| **`tea-rags update` exits 127**             | `npm not found in PATH. Install Node.js or update tea-rags manually.`                   | `npm` binary missing. Reinstall Node.js or add `npm` to `PATH`. The command never falls back to `pnpm`/`yarn`/`bun` — invoke them yourself: `pnpm add -g tea-rags@latest`, `yarn global add tea-rags@latest`, `bun add -g tea-rags@latest`.                  |
| **postinstall doesn't run on update**       | After `tea-rags update`, native binaries or setup hooks weren't refreshed               | tea-rags forces `npm_config_ignore_scripts=false` in the spawn env, so even a user-level `ignore-scripts=true` in `~/.npmrc` is overridden. If postinstall still doesn't run, check the npm exit code in your terminal output — a non-zero code is forwarded. |
| **`EACCES` during `npm install -g`**        | Permission denied writing to global prefix                                              | Either use `sudo npm install -g tea-rags@latest` once, or set a user-writable prefix: `npm config set prefix ~/.npm-global` then add `~/.npm-global/bin` to `PATH`. Then re-run `tea-rags update`.                                                          |
| **prime never shows the package section**   | Even when you know a newer version exists                                               | Cache may be stuck on an old "up-to-date" response. Delete `~/.tea-rags/update-check.json` to force a fresh fetch on next prime.                                                                                                                            |
| **prime hangs on update check**             | Digest takes >2s to render                                                              | The HTTP call has a 1.5s timeout running in parallel with Qdrant queries. If it consistently times out, the negative cache (5min) skips the check entirely on subsequent runs. Confirm registry reachability outside tea-rags.                              |
| **Corrupt cache JSON**                      | No symptom — self-heals                                                                  | If `~/.tea-rags/update-check.json` becomes unparseable or has a wrong schema, the next read deletes it and returns null. Next prime/update re-fetches and rewrites.                                                                                          |
| **Downgrade scenario (installed > latest)** | prime stays silent; `tea-rags update` reports `is up to date`                            | By design — when installed semver is **greater** than registry latest (e.g. testing a pre-release locally), the status is `up-to-date`. No downgrade is offered.                                                                                            |

---

## Error Codes Reference

Full table of all structured error codes returned by the MCP server.

The `INFRA_KEV_*` codes are not listed here: they belong to an experimental,
undocumented feature that carries no particular value.

| Code                                   | Class                        | HTTP | Message Template                                               | Hint Template                                                          |
| -------------------------------------- | ---------------------------- | ---- | -------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `UNKNOWN_ERROR`                        | `UnknownError`               | 500  | The original error's message (a fallback text when nothing was thrown as an `Error`) | Check server logs for details. If this looks like a TeaRAGs bug, your agent can file an issue with the `tea-rags:report-issue` skill |
| `INPUT_COLLECTION_NOT_PROVIDED`        | `CollectionNotProvidedError` | 400  | Either 'collection' or 'path' parameter is required. (When the server cwd is known: No 'project', 'path' or 'collection' given, and the server cwd '`{ambientCwd}`' is not inside a registered project.) | Provide a 'collection' name or a 'path' to the codebase. (Known cwd: pass `path=<your working directory>` (or `project=<alias>`, `collection=<name>`).) |
| `INPUT_MISSING_ARGUMENT`               | `MissingArgumentError`       | 400  | Missing required arguments: `{args}`                           | Provide all required arguments                                         |
| `INPUT_INVALID_PARAMETER`              | `InvalidParameterError`      | 400  | Invalid parameter "`{parameter}`": `{detail}`                  | Check the parameter value and try again                                |
| `INPUT_LANGUAGE_NOT_IN_INDEX`          | `LanguageNotInIndexError`    | 400  | Invalid parameter "languages": no files of `{absent}` in the index. The index holds: `{indexHolds}` | Drop the absent language from `--languages`, or index files of it first |
| `INPUT_CONTAINS_UNAVAILABLE`           | `ContainsUnavailableError`   | 501  | find_symbol contains: is unavailable — this server has no literal matcher wired. | Search the literal with the default code search tool, then `find_symbol` the enclosing symbols |
| `INPUT_UNKNOWN_ARCHITECTURE_COMPONENT` | `UnknownArchitectureComponentError` | 400 | Unknown architecture component "`{component}`": no component of the layering graph has this path. | Take the component from a knot finding's `evidence.drillDown.knotOf`, or from any finding's component names |
| `INPUT_UNKNOWN_RESTRUCTURE_COMPONENT`  | `UnknownRestructureComponentError` | 400 | restructure[`{opIndex}`] names unknown architecture component "`{component}`". | Take component names from the report's findings (sourceComponent, targetComponent, component) |
| `INPUT_UNKNOWN_RESTRUCTURE_FILE`       | `UnknownRestructureFileError` | 400 | restructure[`{opIndex}`] names files outside the production graph: `{files}`. | Use repo-relative paths of indexed production files, as findings' evidence names them |
| `INPUT_UNKNOWN_RESTRUCTURE_EDGE`       | `UnknownRestructureEdgeError` | 400 | restructure[`{opIndex}`] removes an edge the production graph does not hold: `{from}` → `{to}`. | Name a file edge as findings' evidence names it (base paths, source → target), each at most once |
| `INPUT_UNKNOWN_RERANK_SIGNAL`          | `UnknownRerankSignalError`   | 400  | rerank.custom names unknown signal(s): `{unknown}`.            | Valid rerank.custom keys: `{validSignals}`. Catalog: `tea-rags://guide/signals` |
| `INPUT_CONTAINS_LITERAL_TOO_SHORT`     | `ContainsLiteralTooShortError` | 400 | contains literal "`{literal}`" is shorter than `{minLength}` chars. | Pass identifiers or phrases of `{minLength}`+ chars; drop the short one or lengthen it to the full name |
| `INPUT_UNKNOWN_SUB_COLLECTION`         | `UnknownSubCollectionError`  | 400  | Project '`{project}`' has no collection '`{collection}`'. Declared: `{declared}` | Pick a declared name, or index the collection first (`index_codebase` with `collection=<name>`) |
| `INPUT_SUB_COLLECTION_DISABLED`        | `SubCollectionDisabledError` | 400  | Collection '`{collection}`' of project '`{project}`' is disabled (enabled: false) | Set `enabled: true` for it in `.tea-rags/collections.local.yml` (this machine) or `collections.yml`, then index the project |
| `INPUT_COLLECTION_LIST_NOT_SUPPORTED`  | `CollectionListNotSupportedError` | 400 | `{reader}` reads one collection: a collection list, '*' or a group is not accepted here | Pass one collection name (or none for the project's main collection) |
| `INPUT_PATH_IN_UNINDEXED_SUBMODULE`    | `SubmoduleNotIndexedError`   | 400  | '`{path}`' is inside submodule (or nested repository) '`{root}`' of `{superproject}` — a separate repository that is not indexed | Index it (`tea-rags index-codebase <root> --name <alias>`), or address the superproject (path=`{superproject}`) |
| `INPUT_INVALID_DOCUMENT_METADATA_SCHEMA` | `InvalidDocumentMetadataSchemaError` | 400 | Invalid document metadata schema: `{detail}`            | Pass a JSON Schema whose top level is `{ "type": "object", "properties": { ... } }` — it validates each document's metadata |
| `INPUT_DOCUMENT_METADATA_SCHEMA_VIOLATION` | `DocumentMetadataSchemaViolationError` | 400 | `{count}` metadata violation(s) against the schema of collection "`{collection}`"; no document was added: `{violations}` | Fix the listed metadata fields and resend the whole batch. `get_collection_info` shows the collection schema |
| `INPUT_AMBIGUOUS_DOC_SECTION`          | `AmbiguousDocSectionsError`  | 400  | ambiguous doc sections, nothing acknowledged: `{doc} § {heading}: ordinal {n} (lines {start}-{end}), …` | Read the candidate sections and resend the call with `ordinal` on each ambiguous locator |
| `INFRA_QDRANT_UNAVAILABLE`             | `QdrantUnavailableError`     | 503  | Qdrant is not reachable at `{url}`                             | Start Qdrant: `docker compose up -d`, or verify `QDRANT_URL={url}`     |
| `INFRA_QDRANT_STARTING`                | `QdrantStartingError`        | 503  | Qdrant daemon at `{url}` is starting up                        | The embedded daemon was spawned a moment ago and has not bound the port yet. Retry in 3-10 seconds; the hint adds platform commands to observe progress |
| `INFRA_QDRANT_RECOVERING`              | `QdrantRecoveringError`      | 503  | Qdrant daemon at `{url}` is recovering shards                  | The daemon is alive but loading shards or merging segments; large collections can take 1-5 minutes. Retry in 30-120 seconds |
| `INFRA_QDRANT_TIMEOUT`                 | `QdrantTimeoutError`         | 504  | Qdrant operation "`{operation}`" timed out at `{url}`          | Check Qdrant health at `{url}/healthz` and consider increasing timeout |
| `INFRA_QDRANT_OPERATION_FAILED`        | `QdrantOperationError`       | 500  | Qdrant `{operation}` failed: `{detail}`                        | Check Qdrant logs for details                                          |
| `INFRA_QDRANT_OPTIMIZER_ERROR_PERSISTS` | `QdrantOptimizerErrorPersistsError` | 500 | Qdrant optimizer of collection "`{collection}`" still reports an error after recreation: `{optimizerStatus}` | Check the Qdrant server log for the failing optimization (disk space, memory, segment corruption), fix it, then re-run the recover command; a full reindex builds a fresh collection |
| `INFRA_QDRANT_OPTIMIZATION_IN_PROGRESS` | `QdrantOptimizationInProgressError` | 503 | Qdrant collection "`{collectionName}`" is optimizing        | The collection is under background optimization (status=yellow). Wait 1-5 minutes and retry, or run `/tea-rags:force-reindex` to build a new collection in parallel |
| `INFRA_QDRANT_VECTOR_DIMENSION_MISMATCH` | `QdrantVectorDimensionMismatchError` | 500 | Qdrant `{operation}` rejected a vector whose width does not match collection "`{collectionName}`": `{detail}` | Point `EMBEDDING_MODEL` back at the model the index was built with, set `EMBEDDING_DIMENSIONS` to pin the width if the model is not in the built-in table, or re-index from scratch |
| `INFRA_QDRANT_POINT_NOT_FOUND`         | `QdrantPointNotFoundError`   | 404  | Point "`{pointId}`" not found in collection "`{collectionName}`" | The point ID may be stale after a reindex. Run a new search to get current IDs |
| `INFRA_QDRANT_INVALID_QUERY_PARAMETER` | `QdrantInvalidQueryParameterError` | 400 | Qdrant query rejected: `{reason}`                       | Pass query parameters within the documented range                      |
| `INFRA_COLLECTION_ALREADY_EXISTS`      | `CollectionAlreadyExistsError` | 409 | Collection "`{collectionName}`" already exists                | Another session may be indexing into this collection. Wait for it to finish, or restart the MCP server to release stale locks. If the collection is orphaned, use `clear_index` |
| `INFRA_QDRANT_VERSION_TOO_OLD`         | `QdrantVersionTooOldError`   | 503  | Qdrant at `{url}` reports version `{serverVersion}`, required >= `{minVersion}` | Upgrade the Qdrant server to at least `{minVersion}`, or unset `QDRANT_URL` to use the embedded daemon (pinned to a compatible version) |
| `INFRA_QDRANT_DOWNGRADE_NOT_SUPPORTED` | `QdrantDowngradeNotSupportedError` | 409 | Embedded Qdrant binary is `{installedVersion}`, newer than pinned `{pinnedVersion}` — downgrade refused to protect storage integrity | Upgrade tea-rags back to a version that pins >= `{installedVersion}`, or delete the binary and storage at `{binaryDir}` (destroys the index; forces a full reindex) |
| `INFRA_OLLAMA_UNAVAILABLE`             | `OllamaUnavailableError`     | 503  | Ollama is not reachable at `{url}` (with a fallback: at `{url}` (primary) or `{fallbackUrl}` (fallback)); a spent recovery wait is appended | Start Ollama (`open -a Ollama` on macOS, `ollama serve` elsewhere), or verify `EMBEDDING_BASE_URL={url}` (with a fallback: check connectivity to both URLs); the hint may add `EMBEDDING_TUNE_UNAVAILABLE_RETRY_MAX_WAIT_MS` |
| `INFRA_OLLAMA_MODEL_MISSING`           | `OllamaModelMissingError`    | 503  | Ollama model "`{model}`" is not available at `{url}`           | Try `ollama pull {model}`; if the pull fails, check `EMBEDDING_MODEL` (`ollama list` shows installed models) |
| `INFRA_OLLAMA_MODEL_PULL_FAILED`       | `OllamaModelPullFailedError` | 503  | Ollama model "`{model}`" is missing at `{url}` and pulling it failed: `{reason}` | Try `ollama pull {model}`, check `EMBEDDING_MODEL`, or set `EMBEDDING_AUTO_PULL=false` to skip the automatic pull |
| `INFRA_OLLAMA_TIMEOUT`                 | `OllamaTimeoutError`         | 504  | Ollama embedding timed out at `{url}` (`{batchSize}` texts, `{timeoutMs}`ms limit) | Reduce `EMBEDDING_BATCH_SIZE`; multi-text batches are already retried in halves. Timeout = 30s base + 200ms per item |
| `INFRA_OLLAMA_RUNNER_CRASHED`          | `OllamaRunnerCrashError`     | 502  | Ollama model runner crashed at `{url}` (HTTP `{status}`): `{body}` | Batches are retried in halves automatically; if it persists, lower `EMBEDDING_TUNE_BATCH_SIZE` and check the Ollama server log for the runner's exit reason |
| `INFRA_OLLAMA_RESPONSE_ERROR`          | `OllamaResponseError`        | 502 (5xx) / status | Ollama HTTP `{status}` at `{url}`: `{body}`             | Ollama returned an error; check Ollama logs for details                |
| `INFRA_OLLAMA_MALFORMED_RESPONSE`      | `OllamaMalformedResponseError` | 502 | Ollama returned a malformed embed response at `{url}`: expected `{n}` vector(s), got `{m}` | The request was already retried. Check the Ollama logs; a model still loading or memory pressure can return partial batches |
| `INFRA_OLLAMA_CONTEXT_OVERFLOW`        | `OllamaContextOverflowError` | 502 (5xx) / status | Ollama HTTP `{status}` at `{url}`: `{body}`             | A code chunk exceeds the model's context window. Reduce `INGEST_CHUNK_SIZE` or use a model with a larger context |
| `INFRA_OLLAMA_MODEL_REFERENCE_EMPTY`   | `OllamaModelReferenceEmptyError` | 503 | Empty Ollama model reference                              | Pass a model reference such as `nomic-embed-text` or `namespace/name:tag` |
| `INFRA_OLLAMA_REGISTRY_MANIFEST_MISSING` | `OllamaRegistryManifestMissingError` | 503 | Ollama registry has no manifest for `{reference}` (status `{status}`) | Check the model reference spelling and tag against the Ollama library; retry if the registry is unavailable |
| `INFRA_OLLAMA_REGISTRY_MODEL_LAYER_MISSING` | `OllamaRegistryModelLayerMissingError` | 503 | Ollama manifest for `{reference}` has no `{mediaType}` layer | Pick a model that ships GGUF weights; adapter-only or non-model Ollama entries cannot be used |
| `INFRA_LLAMA_SERVER_UNAVAILABLE`       | `LlamaServerUnavailableError` | 503 | No llama-server endpoint is reachable at `{peers}` (with a fallback: `{peers}` (peers) or `{fallbacks}` (fallback)); a spent recovery wait is appended | Start llama-server on the GPU host (`tea-rags llama-server command` prints the launch line), check that the host is awake and its firewall admits the port, and verify `EMBEDDING_BASE_URL` |
| `INFRA_LLAMA_SERVER_MODEL_MISMATCH`    | `LlamaServerModelMismatchError` | 409 | No llama-server endpoint serves EMBEDDING_MODEL=`{model}`: `{url}` serves `{modelPath}` | Fetch the matching GGUF with `tea-rags llama-server fetch-model {model}` and print its launch line with `tea-rags llama-server command` |
| `INFRA_LLAMA_SERVER_RESPONSE_ERROR`    | `LlamaServerResponseError`   | 502 (5xx) / status | llama-server HTTP `{status}` at `{url}`: `{body}`        | For 401/403: set `EMBEDDING_API_KEY` to the `--api-key` the server was started with. Otherwise check the llama-server log on the host |
| `INFRA_LLAMA_SERVER_CONTEXT_OVERFLOW`  | `LlamaServerContextOverflowError` | 502 (5xx) / status | llama-server HTTP `{status}` at `{url}`: `{body}`    | A chunk does not fit the batch or context window. Start the server with `-b` and `-ub` at least the model's context, or reduce `INGEST_CHUNK_SIZE` |
| `INFRA_LLAMA_SERVER_PROBE_FAILED`      | `LlamaServerProbeError`      | 503  | The probe's own reason text                                    | Check what listens at the URL (`lsof -nP -iTCP:<port> -sTCP:LISTEN`) and start llama-server there: `tea-rags llama-server command` |
| `INFRA_LLAMA_SERVER_POOL_PROVISIONING` | `LlamaServerPoolProvisioningError` | 503 | llama-server pool for `{model}` is not ready yet (`{phase}`)  | The pool is still being prepared; retry shortly or run `tea-rags llama-server ensure` |
| `INFRA_LLAMA_SERVER_POOL_PROVISION_FAILED` | `LlamaServerPoolProvisionError` | 503 | llama-server provisioning for `{model}` failed (`{failure}`): `{cause}` | The hint depends on the failure kind (network, checksum, no-asset, unknown-model, disk-full, no-context-length) |
| `INFRA_LLAMA_SERVER_POOL_START_FAILED` | `LlamaServerPoolStartError`  | 503  | Start-specific message from the pool                           | Start-specific hint from the pool                                      |
| `INFRA_LLAMA_SERVER_POOL_BENCH_FAILED` | `LlamaServerPoolBenchError`  | 503  | llama-server pool bench: `{endpoint}` failed an embeddings request (`{detail}`) | Check the instance log under `<data dir>/llama-server/logs`, then re-run `tea-rags llama-server bench` |
| `INFRA_LLAMA_SERVER_POOL_REGISTRY_CORRUPTED` | `LlamaServerPoolRegistryCorruptedError` | 503 | llama-server pool registry `{path}` is not valid JSON | Stop the llama-server processes it listed by hand, then delete `{path}` |
| `INFRA_LLAMA_SERVER_POOL_LOCK_TIMEOUT` | `LlamaServerPoolLockTimeoutError` | 503 | llama-server pool lock for `{model}` is held by pid `{holderPid}`; gave up after `{timeoutMs}` ms | Another tea-rags process is starting this pool; retry once it finishes. If the pid is not tea-rags, delete its lock under `<data dir>/llama-server/locks` |
| `INFRA_LLAMA_SERVER_POOL_DIMENSIONS_MISMATCH` | `LlamaServerPoolDimensionsMismatchError` | 503 | llama-server pool for `{model}` serves `{served}`-dimensional embeddings from `{ggufPath}`, but `{model}` has `{expected}`; the pool was stopped | The GGUF is not `{model}`: re-import the right file with `tea-rags llama-server models add {model} <file>`, or remove it with `tea-rags llama-server models rm {model}` |
| `INFRA_LLAMA_SERVER_MODEL_IN_USE`      | `LlamaServerModelInUseError` | 503  | llama-server model `{reference}` is in use by `{holders}`; its GGUF was not removed | Stop the pool (`tea-rags llama-server stop --model <model>`) or switch the project to another `EMBEDDING_MODEL`, then retry `tea-rags llama-server models rm` |
| `INFRA_LLAMA_SERVER_LOCAL_GGUF_INVALID` | `LlamaServerLocalGgufInvalidError` | 503 | `{path}` cannot be imported as a llama-server GGUF: `{detail}` | Pass a GGUF file produced by llama.cpp (`convert_hf_to_gguf.py`, optionally `llama-quantize`) |
| `INFRA_LLAMA_SERVER_LOCAL_GGUF_MANIFEST_CORRUPTED` | `LlamaServerLocalGgufManifestCorruptedError` | 503 | llama-server local GGUF import manifest `{path}` is not valid JSON | Delete `{path}`, then re-run `tea-rags llama-server models add` for each imported model |
| `INFRA_LLAMA_SERVER_AUTOSTART_UNSUPPORTED_PLATFORM` | `LlamaServerAutostartUnsupportedPlatformError` | 503 | llama-server autostart is not supported on `{platform}` | Supported: macOS (launchd), Linux (systemd --user), Windows (Task Scheduler). Run `tea-rags llama-server ensure --all` from your own login script instead |
| `INFRA_LLAMA_SERVER_AUTOSTART_COMMAND_FAILED` | `LlamaServerAutostartCommandError` | 503 | llama-server autostart: `{command}` exited with code `{exitCode}` | Hint comes from the failing command |
| `INFRA_LLAMA_SERVER_BINARY_MISSING`    | `LlamaServerBinaryMissingError` | 503 | llama.cpp `{build}` archive extracted to `{installDir}` holds no llama-server binary | Re-run the command to download the archive again; a repeated failure means the release asset layout changed, report it |
| `INFRA_EMBEDDING_MODEL_MISMATCH`       | `EmbeddingModelMismatchError` | 409 | Embedding model mismatch: collection indexed with "`{expected}`", current config uses "`{actual}`" | Fix `EMBEDDING_MODEL` to "`{expected}`", or force re-index with `forceReindex=true` |
| `INFRA_EMBEDDING_MODEL_NOT_PUBLISHED`  | `EmbeddingModelNotPublishedError` | 404 | Embedding model "`{modelId}`" is not published as a GGUF yet | Choose another model (`tea-rags llama-server choose-model`), or wait until its GGUF is published |
| `INFRA_ONNX_MODEL_LOAD_FAILED`         | `OnnxModelLoadError`         | 503  | Failed to load ONNX model from `{modelPath}`                   | Verify the model path exists and has correct permissions               |
| `INFRA_ONNX_INFERENCE_FAILED`          | `OnnxInferenceError`         | 500  | ONNX inference failed: `{detail}`                              | Check input dimensions and model compatibility                         |
| `INFRA_ONNX_PACKAGE_MISSING`           | `OnnxPackageMissingError`    | 503  | ONNX provider requires additional packages                     | Install them with `npm install @huggingface/transformers@next`         |
| `INFRA_OPENAI_RATE_LIMIT`              | `OpenAIRateLimitError`       | 429  | OpenAI API rate limit exceeded                                 | Wait and retry, or check your OpenAI plan limits                       |
| `INFRA_OPENAI_AUTH_FAILED`             | `OpenAIAuthError`            | 401  | OpenAI API authentication failed                               | Verify your `OPENAI_API_KEY` is set and valid                          |
| `INFRA_COHERE_RATE_LIMIT`              | `CohereRateLimitError`       | 429  | Cohere API rate limit exceeded                                 | Wait and retry, or check your Cohere plan limits                       |
| `INFRA_COHERE_API`                     | `CohereApiError`             | 502  | Cohere API error: `{detail}`                                   | Check Cohere API status and configuration                              |
| `INFRA_VOYAGE_RATE_LIMIT`              | `VoyageRateLimitError`       | 429  | Voyage API rate limit exceeded                                 | Wait and retry, or check your Voyage plan limits                       |
| `INFRA_VOYAGE_API`                     | `VoyageApiError`             | 502  | Voyage AI API error: `{detail}`                                | Check Voyage AI API status and configuration                           |
| `INFRA_GIT_CLI_NOT_FOUND`              | `GitCliNotFoundError`        | 503  | Git CLI is not installed or not in PATH                        | Install git: https://git-scm.com/downloads                             |
| `INFRA_GIT_CLI_TIMEOUT`                | `GitCliTimeoutError`         | 504  | Git command "`{command}`" timed out after `{timeoutMs}`ms      | The repository may be too large, or git is unresponsive                |
| `INFRA_GIT_GREP_FAILED`                | `GitGrepFailedError`         | 500  | Literal search (git grep) failed in "`{root}`"                 | Check that the path exists and is a readable directory; git's stderr is in the cause |
| `INFRA_VCS_ADAPTER_UNAVAILABLE`        | `VcsAdapterUnavailableError` | 503  | `{adapter}` adapter selected (GIT_ADAPTER=`{adapter}`) but the binding failed to load. Cause: `{cause}` | Install the binding (platform-specific steps are in the hint), then retry, or set `GIT_ADAPTER=git` to use the CLI adapter |
| `INFRA_CODEGRAPH_DATABASE_MISSING`     | `CodegraphDatabaseMissingError` | 404 | No codegraph database at `{dbPath}`                          | The collection was indexed without codegraph. Turn it on with `tea-rags projects set-env --name <alias> CODEGRAPH_ENABLED=true` and re-index to build it |
| `INFRA_DUCKDB_OPEN_FAILED`             | `DuckDbOpenFailedError`      | 503  | Failed to open DuckDB at `{dbPath}`                            | Lock contention: DuckDB is single-writer per file, so stop the duplicate tea-rags server or wait for it to idle out. Otherwise the file is unreadable: remove it and re-index to rebuild the graph |
| `INFRA_CODEGRAPH_DATABASE_ADVISORY_LOCK_HELD` | `DatabaseFileAdvisoryLockHeldError` | 503 | Could not set lock on file "`{dbPath}`": Conflicting lock is held in tea-rags advisory lock `{lockPath}` (PID `{holderPid}`) | Another tea-rags process has this codegraph database open read-write. Wait for it to idle out or stop it; a lock left by a crashed process is reclaimed automatically |
| `INFRA_CODEGRAPH_DB_HELD_BY_FOREIGN_DAEMON` | `CodegraphDatabaseHeldByForeignDaemonError` | 503 | Codegraph database `{dbPath}` is held by the codegraph daemon of another build (pid `{pid}`, build `{build}`), which still has a client connected. Stop that session or daemon and retry | Finish or stop that session, or point every session at one build, then re-run |
| `INFRA_CODEGRAPH_DAEMON_STALE_BUILD`   | `CodegraphDaemonStaleBuildError` | 503 | Codegraph daemon at `{socketPath}` still runs a different build after `{n}` restart attempt(s) — restart the MCP server (`/mcp reconnect`) so it and the daemon load one build | Another live tea-rags session from another build tree likely keeps respawning the daemon. Let it finish or point every session at one build, then `/mcp reconnect` |
| `INFRA_CODEGRAPH_CLIENT_STALE_BUILD`   | `CodegraphClientStaleBuildError` | 503 | This tea-rags process runs build `{client}`, but the build on disk and the daemon at `{socketPath}` are `{daemon}`, and the daemon cannot serve it — restart the MCP server (`/mcp reconnect`) | This process predates the last rebuild, `npm link` or `npm i -g`; reconnect the MCP server or restart the client that launched it |
| `INFRA_CODEGRAPH_CLIENT_BUILD_TREE_GONE` | `CodegraphClientBuildTreeGoneError` | 503 | This tea-rags process runs build `{fingerprint}`, whose build tree is no longer on disk, and no daemon of that build is listening at `{socketPath}` | The tree was rebuilt, re-linked or uninstalled: reconnect the MCP server (`/mcp reconnect`) or restart the client that launched it |
| `INFRA_CODEGRAPH_DAEMON_BUILD_SKEW`    | `CodegraphDaemonBuildSkewError` | 503 | Codegraph daemon at `{socketPath}` runs an older build without op(s) `{ops}` (or another build that predates capability advertisement) | Restart the daemon from the current build: reconnect the MCP server or re-run the index from the CLI, which drains and respawns a stale daemon |
| `INFRA_CODEGRAPH_DAEMON_DRAIN_REFUSED` | `CodegraphDaemonDrainRefusedError` | 503 | Codegraph daemon at `{socketPath}` refused the shutdown drain: another connection still has writes in flight | The daemon stays up and the writes finish untouched. Re-run the operation, or point every session at one build and `/mcp reconnect` |
| `INFRA_CODEGRAPH_DAEMON_BUILD_UNAVAILABLE` | `CodegraphDaemonBuildUnavailableError` | 503 | No codegraph daemon is running for this process's build (key `{buildKey}`, socket `{socketPath}`) and this pool cannot spawn one | Run one index step on the main thread (its pool cold-spawns the daemon) or reconnect the MCP server, then retry |
| `INFRA_CODEGRAPH_DAEMON_EXIT_TIMEOUT`  | `CodegraphDaemonExitTimeoutError` | 503 | Stale codegraph daemon at `{socketPath}` did not exit within `{timeoutMs}`ms after a shutdown request | The daemon looks wedged and holds the DuckDB lock. Inspect it via the pid file next to the socket and stop it manually; a fresh one spawns on the next write |
| `INFRA_CODEGRAPH_DAEMON_UNREACHABLE`   | `CodegraphDaemonUnreachableError` | 503 | DaemonGraphDbClient failed to connect to `{socketPath}` within `{connectTimeoutMs}`ms: `{detail}` — its output is in `{logPath}` | The daemon is not running or crashed on start; its log says why. `/mcp reconnect` or re-running the index spawns a fresh daemon |
| `INFRA_CODEGRAPH_DAEMON_UNRESPONSIVE`  | `CodegraphDaemonUnresponsiveError` | 503 | Codegraph daemon at `{socketPath}` answered nothing for `{silentForMs}`ms with `{pendingCalls}` call(s) pending | The daemon is wedged or its connection is dead. Its pid is in `codegraph-daemon.pid` next to the socket, output in `codegraph-daemon.log`; stopping it lets the next run spawn a fresh one |
| `INFRA_DUCKDB_STREAM_INCOMPLETE`       | `DuckDbStreamIncompleteError` | 500 | DuckDB stream on `{dbPath}` ended early (or by a session close) after `{count}` rows | A streamed read stopped before completing, so nothing computed from it was persisted. Re-run the operation |
| `INFRA_DUCKDB_CLOSE_FAILED`            | `DuckDbCloseFailedError`     | 500  | Failed to close DuckDB at `{dbPath}`                           | The driver rejected the close; the file may stay locked until the process exits |
| `INFRA_CODEGRAPH_STORAGE_COMPACTION_FAILED` | `CodegraphStorageCompactionFailedError` | 500 | Codegraph storage compaction of `{dbPath}` failed at the `{stage}` stage | The original file is untouched (reopen stage: the compacted file is in place and reopens on the next operation). The next index run retries |
| `INFRA_CODEGRAPH_STORAGE_CONVERSION_FAILED` | `CodegraphStorageConversionFailedError` | 500 | DuckDB 2.0 storage conversion of `{dbPath}` failed at `{stage}` | The original database remains usable: stop other codegraph writers, check free disk space and retry. Reopen stage: retry with this or a newer build |
| `INFRA_CODEGRAPH_SNAPSHOT_EXPORT_FAILED` | `CodegraphSnapshotExportFailedError` | 500 | Codegraph snapshot of `{dbPath}` to `{targetPath}` failed at the `{stage}` stage | The live database is untouched and the export is safe to retry |
| `INFRA_NATIVE_ASSET_DOWNLOAD_FAILED`   | `NativeAssetDownloadError`   | 503  | Downloading `{url}` failed (`{detail}`)                        | Retry; check the network connection and, behind a proxy, that `HTTPS_PROXY` is set |
| `INFRA_NATIVE_ASSET_INTEGRITY_MISMATCH` | `NativeAssetIntegrityError` | 503  | sha256 mismatch for `{fileName}` from `{url}`: expected `{expected}`, got `{actual}` | Re-run the command to download it again; a repeated mismatch means the upstream asset changed |
| `INFRA_RUSTC_DRIVER_RELEASE_UNAVAILABLE` | `RustcDriverReleaseUnavailableError` | 503 | No prebuilt rustc call-site driver: `{detail}`            | Build it locally: `rustup toolchain install <pin> -c rustc-dev,rust-src`, then reindex — the driver is built on first use |
| `INFRA_RUSTC_DRIVER_RELEASE_STALE`     | `RustcDriverReleaseStaleError` | 503 | Stale rustc driver release: built for `{pin} {hash}`, this tea-rags expects `{pin} {hash}` | Install the driver from the release matching this tea-rags version (`tea-rags rustc-driver install --release <x.y.z>`) |
| `INFRA_UNIX_SOCKET_DIR_FOREIGN_OWNER`  | `UnixSocketDirForeignOwnerError` | 503 | Unix socket alias directory `{aliasDir}` is owned by uid `{ownerUid}`, not by this user; the daemon cannot listen there | Remove the directory (it is not yours), or shorten `TEA_RAGS_DATA_DIR` / `HOME` so the daemon socket fits the platform's unix socket path limit |
| `INFRA_ALIAS_OPERATION`                | `AliasOperationError`        | 500  | Alias operation "`{operation}`" failed: `{detail}`             | Check Qdrant server status and collection names                        |
| `INGEST_NOT_INDEXED`                   | `NotIndexedError`            | 404  | Codebase at "`{path}`" is not indexed                          | Run `index_codebase` first to index the codebase at `{path}`           |
| `INGEST_COLLECTION_EXISTS`             | `CollectionExistsError`      | 409  | Collection "`{collectionName}`" already exists                 | Use a different collection name or delete the existing collection first |
| `INGEST_SNAPSHOT_MISSING`              | `SnapshotMissingError`       | 404  | Snapshot not found at "`{path}`"                               | Ensure the snapshot file exists and the path is correct                |
| `INGEST_SNAPSHOT_CORRUPTED`            | `SnapshotCorruptedError`     | 400  | Snapshot corrupted: `{detail}`                                 | Delete the snapshot and re-index the codebase with `forceReindex=true` |
| `INGEST_MIGRATION_FAILED`              | `MigrationStepError`         | 500  | Migration "`{stepName}`" failed in pipeline "`{pipeline}`": `{cause}` | Check the error details and retry. If persistent, try `forceReindex=true` |
| `INGEST_VERSION_CLAIM_FAILED`          | `VersionedCollectionClaimError` | 409 | Versions v`{first}`..v`{last}` of "`{baseCollectionName}`" are all held by live indexing runs | Wait for the runs in flight to finish, then retry; stale markers age out within 10 minutes |
| `INGEST_INDEXING_IN_PROGRESS`          | `IndexingAlreadyInProgressError` | 409 | Indexing of "`{path}`" is already running — in the background or in another session. Retry after it finishes; `get_index_status` shows its progress. | Wait until `get_index_status` no longer reports indexing or enrichment in progress, then retry |
| `INGEST_INDEXING_LOCK_UNAVAILABLE`     | `IndexingLockUnavailableError` | 500 | Indexing lock "`{lockPath}`" could not be used (`: {cause}` when known) | Check that `$TEA_RAGS_DATA_DIR` (default `~/.tea-rags`) is a writable directory |
| `INGEST_PROCESS_BUILD_STALE`           | `IndexingProcessBuildStaleError` | 503 | The tea-rags build on disk changed since this process started (loaded `{loaded}`, on disk `{onDisk}`) — indexing was refused before any work, because this process's worker threads would load the new build and disagree with it mid-run | Reads keep working. Run the CLI in a fresh process (`tea-rags index-codebase <path>` or `--project <alias>`), or reconnect the MCP server (`/mcp reconnect`) and retry; retrying on the same process keeps refusing |
| `INGEST_INDEXING_FAILED`               | `IndexingFailedError`        | 500  | Full indexing failed: `{detail}`                               | Check server logs for details, or retry with `forceReindex=true`       |
| `INGEST_REINDEX_FAILED`                | `ReindexFailedError`         | 500  | Incremental re-indexing failed: `{detail}`                     | Check server logs for details, or re-index with `forceReindex=true`    |
| `INGEST_PARTIAL_DELETION`              | `PartialDeletionError`       | 500  | Failed to delete `{failed}` of `{attempted}` files             | Rerun reindex to retry, or `/tea-rags:force-reindex` for a full rebuild |
| `INGEST_PIPELINE_NOT_STARTED`          | `PipelineNotStartedError`    | 500  | `{component}` not started                                      | Call `start()` before using the pipeline (internal — report as a bug)  |
| `INGEST_INVARIANT_VIOLATED`            | `IngestInvariantError`       | 500  | Invariant violated: `{detail}`                                 | This is a programming error — report it as a bug                       |
| `INGEST_PAYLOAD_TOO_LARGE`             | `QdrantPayloadTooLargeError` | 400  | Qdrant payload too large for "`{path}`": `{detail}`            | File quarantined; retried automatically on the next index pass. Reserved: the current upsert path does not raise it yet |
| `INGEST_FILE_READ_FAILED`              | `FileReadError`              | 400  | Failed to read "`{path}`": `{detail}`                          | File quarantined; retried automatically on the next index pass - see [Quarantine](/operations/quarantine) |
| `INGEST_FILE_PARSE_FAILED`             | `FileParseError`             | 400  | Failed to parse "`{path}`": `{detail}`                         | File quarantined; retried automatically on the next index pass. A parse failure on valid source is usually a chunker bug — your agent can file an issue via the `tea-rags:report-issue` skill - see [Quarantine](/operations/quarantine) |
| `INGEST_RECIPE_FORMAT_INVALID`         | `RecipeFormatError`          | 400  | Invalid recipe "`{path}`": `{field}` `{reason}`                | Fix the recipe file. It is skipped, not retried, until its content changes |
| `INGEST_CHUNK_OVERSIZED`               | `ChunkOversizedError`        | 400  | Chunk in "`{path}`" oversized: `{detail}`                      | File quarantined; retried automatically on the next index pass - see [Quarantine](/operations/quarantine). Lowering `INGEST_CHUNK_SIZE` shrinks the chunks |
| `INGEST_EMBEDDING_REJECTED`            | `EmbeddingRejectedError`     | 400  | Embedding rejected for "`{path}`": `{detail}`                  | File quarantined; retried automatically on the next index pass - see [Quarantine](/operations/quarantine) |
| `INGEST_WORKER_TIMEOUT`                | `WorkerTimeoutError`         | 504  | `{pool}` worker did not respond for "`{request}`" within `{timeoutMs}`ms | The hung worker was recycled and the pool recovered capacity. A genuinely large file may need a higher `CHUNKER_WORKER_TIMEOUT_MS`; otherwise report the crash/deadlock |
| `INGEST_SEED_MARKER_UNREADABLE`        | `WorktreeSeedMarkerUnreadableError` | 503 | Could not read the indexing marker of "`{collectionName}`" to check for a pending worktree seed | Nothing was stamped or rebuilt. Retry the run once Qdrant answers; the recompute re-reads the marker before it rebuilds anything |
| `INGEST_SEED_MARKER_UNCONFIRMED`       | `WorktreeSeedMarkerUnconfirmedError` | 503 | Qdrant did not confirm the pending worktree seed rewrite on the indexing marker of "`{collectionName}`" within the write-barrier budget | The seed is treated as still owed. Retry once Qdrant has drained its update queue, or raise `QDRANT_TUNE_WRITE_BARRIER_BUDGET_MS` |
| `EXPLORE_COLLECTION_NOT_FOUND`         | `CollectionNotFoundError`    | 404  | Collection "`{collectionName}`" not found                      | Run `index_codebase` first to create and populate the collection       |
| `EXPLORE_HYBRID_NOT_ENABLED`           | `HybridNotEnabledError`      | 400  | Collection "`{collectionName}`" does not have hybrid search enabled | Create a new collection with `enableHybrid` set to true           |
| `EXPLORE_INVALID_QUERY`                | `InvalidQueryError`          | 400  | Invalid query: `{reason}`                                      | Provide a non-empty search query (the hint can be overridden per call) |
| `EXPLORE_CHUNK_NOT_FOUND`              | `ChunkNotFoundError`         | 404  | No chunk carries the named symbolIds, or a chunk ID is stale             | Chunk IDs are ephemeral — reindex changes them. Run a new search to get current IDs |
| `EXPLORE_INVALID_STRATEGY`             | `InvalidStrategyError`       | 400  | Unknown search strategy type: `{type}`                         | Use one of: vector, hybrid, scroll-rank                                |
| `EXPLORE_UNKNOWN_FILTER_PRESET`        | `UnknownFilterPresetError`   | 400  | Unknown filter preset: "`{name}`"                              | Use a registered filter-preset name                                    |
| `EXPLORE_EMPTY_FILTER_PRESET`          | `EmptyFilterPresetError`     | 400  | No valid filter-preset names in "`{input}`"                    | Provide a comma-separated list of at least one registered filter-preset name |
| `EXPLORE_WORKING_TREE_EMBEDDING_MALFORMED` | `WorkingTreeEmbeddingMalformedError` | 502 | Embedding provider answered `{answered}` vectors for `{asked}` working-tree chunks | Check the embedding provider's health; the answer ranks those chunks without a vector |
| `TRAJECTORY_GIT_BLAME_FAILED`          | `GitBlameFailedError`        | 500  | Git blame failed for "`{file}`"                                | Ensure the file is tracked by git and the repository is not corrupted  |
| `TRAJECTORY_GIT_LOG_TIMEOUT`           | `GitLogTimeoutError`         | 504  | Git log timed out after `{timeoutMs}`ms                        | Try reducing the scope of the operation or increasing the timeout      |
| `TRAJECTORY_GIT_NOT_AVAILABLE`         | `GitNotAvailableError`       | 503  | Git is not available                                           | Ensure git is installed and accessible in PATH                         |
| `TRAJECTORY_GIT_CHURN_WALK_THREAD_FAILED` | `ChunkChurnWalkThreadError` | 500 | Chunk-churn walk thread failed: `{detail}`                    | The next chunk dispatch spawns a fresh walk thread; backfill/recovery re-enrich the affected chunks |
| `TRAJECTORY_STATIC_PARSE_FAILED`       | `StaticParseFailedError`     | 500  | Failed to parse "`{file}`"                                     | The file may contain syntax errors or use an unsupported language      |
| `TRAJECTORY_CODEGRAPH_SPILL_IO_FAILED` | `CodegraphSpillIoError`      | 500  | Codegraph spill `{op}` failed at `{spillPath}`                 | Verify the codegraph data directory is writable and has free space. The next ingest pass recreates the spill file |
| `TRAJECTORY_CODEGRAPH_RESOLVE_FAILED`  | `CodegraphResolveError`      | 500  | Codegraph resolve failed after `{filesProcessed}` files (`: {cause}` when known) | The graph DB is consistent up to the last CHECKPOINT (every 500 files). Run `index_codebase` again to retry the unflushed range |
| `TRAJECTORY_CODEGRAPH_CHECKPOINT_FAILED` | `CodegraphCheckpointError` | 500  | Codegraph CHECKPOINT failed                                    | DuckDB could not flush the WAL; a common cause is the WAL outgrowing `temp_directory` free space |
| `TRAJECTORY_CODEGRAPH_METRICS_FAILED`  | `CodegraphMetricsError`      | 500  | Codegraph metrics recompute failed at `{stage}`                | Graph data is consistent but cycle/pagerank tables may be stale. Re-run `index_codebase` to refresh the derived metrics |
| `TRAJECTORY_CODEGRAPH_WORKING_TREE_GRAPH_INCOMPLETE` | `WorkingTreeGraphIncompleteError` | 500 | Working-tree graph at `{dbPath}` is incomplete: `{defect}` | The answer falls back to the indexed graph. Re-run with `DEBUG=true` to see the metrics recompute or checkpoint failure behind it |
| `CONFIG_VALUE_INVALID`                 | `ConfigValueInvalidError`    | 400  | Invalid value "`{value}`" for configuration field "`{field}`" (a project config file raises it as `{file}: {detail}`) | Expected one of: `{expected}` (project config: its `env` map takes registry env keys only, as block YAML) |
| `CONFIG_VALUE_MISSING`                 | `ConfigValueMissingError`    | 400  | Required configuration field "`{field}`" is not set            | Set the `{envVar}` environment variable                                |
| `INFRA_REGISTRY_FILE_CORRUPTED`        | `RegistryFileCorruptedError` | 500  | Registry file at `{path}` is corrupted: `{reason}`             | Delete the file and re-run indexing, or run `tea-rags doctor` to regenerate from Qdrant |
| `INFRA_REGISTRY_WRITE_FAILED`          | `RegistryWriteError`         | 500  | Failed to write registry file at `{path}`                      | Check disk space and write permissions on the data directory           |
| `INFRA_REGISTRY_CONCURRENCY`           | `RegistryConcurrencyError`   | 503  | Registry file at `{path}` is locked by another writer (waited 2000 ms) / was modified concurrently across 5 attempts | Retry the operation; if it persists, check for runaway tea-rags processes |
| `INFRA_REGISTRY_QDRANT_BACKEND_UNRESOLVED` | `RegistryQdrantBackendUnresolvedError` | 409 | Project '`{project}`' has a registry entry written by tea-rags `{version}` that is flagged embedded yet stores `{qdrantUrl}`, which is not an embedded-daemon address — the backend cannot be resolved | Releases before 1.34.0 wrote the URL and the embedded flag independently. Re-register the project: `tea-rags index-codebase --path <dir> --name {project}` |
| `INFRA_REGISTRY_NAME_CONFLICT`         | `RegistryNameConflictError`  | 409  | Project name '`{name}`' is not unique — already used by '`{existingCollectionName}`' | Pre-validate via `CollectionRegistry.findByName` before `setName`, or surface this as a 409 to the user |
| `INPUT_PROJECT_NOT_REGISTERED`         | `ProjectNotRegisteredError`  | 400  | Project '`{name}`' is not registered. Available: `{list}`      | Register the project via `index_codebase`, or pick a name from the available list |
| `INPUT_PROJECT_NAME_NOT_UNIQUE`        | `ProjectNameNotUniqueError`  | 400  | Project name '`{name}`' is not unique — already used by '`{existingCollectionName}`' | Choose a different name or remove the existing project |
| `INPUT_PROJECT_PATH_ALREADY_REGISTERED` | `ProjectPathAlreadyRegisteredError` | 400 | Path '`{path}`' is already registered as '`{name}`' (or: under collection '`{collectionName}`' (no alias)) | Use the existing alias, or unregister it first if you want a different name for this path |
| `INPUT_PROJECT_ALIAS_STALE`            | `StaleProjectAliasError`     | 400  | Project alias '`{name}`' points at '`{stalePath}`', which no longer exists on disk | Unregister the stale alias (`tea-rags unregister {name}`) or re-register it with a live path (`tea-rags register --name {name} --path <new-path>`) |
| `INPUT_PROJECT_NAME_INVALID`           | `ProjectNameInvalidError`    | 400  | Project name '`{name}`' is invalid: contains invalid characters / exceeds maximum length / is empty | Names must be non-empty, within length limits, and match the allowed character set |
| `INPUT_PATH_NOT_EXISTS`                | `PathDoesNotExistError`      | 400  | Path '`{path}`' does not exist                                 | Provide an absolute path to an existing directory                      |
| `INPUT_PROJECT_PATH_MISSING`           | `ProjectPathMissingError`    | 400  | Project '`{name}`' has no path stored — re-register it before using as an alias | Run `tea-rags projects register --path <dir> --name <alias>`  |
| `INPUT_PROJECT_ENV_KEY_UNKNOWN`        | `ProjectEnvKeyUnknownError`  | 400  | Unknown project env key '`{key}`'                              | Only keys an indexing run reads per project are accepted (e.g. `INGEST_CHUNK_SIZE`, `CODEGRAPH_ENABLED`, `TRAJECTORY_GIT_ENABLED`); secrets and server settings are never stored per project |

---

## MCP Response Format

When an error occurs, the MCP server returns a structured JSON error response:

```json
{
  "isError": true,
  "content": [
    {
      "type": "text",
      "text": "Error [INFRA_QDRANT_UNAVAILABLE]: Qdrant is not reachable at http://localhost:6333\n\nHint: Start Qdrant: docker compose up -d, or verify QDRANT_URL=http://localhost:6333"
    }
  ]
}
```

The `text` field always follows the pattern:

```text
Error [<CODE>]: <message>

Hint: <hint>
```

For unknown/unexpected errors, the response includes the full stack trace in
debug mode:

```json
{
  "isError": true,
  "content": [
    {
      "type": "text",
      "text": "Error [UNKNOWN_ERROR]: Unexpected error: Cannot read properties of undefined\n\nHint: Check server logs for details"
    }
  ]
}
```

Enable debug logging with `DEBUG=1` to get full stack traces in the server logs.

---

## FAQ

### Does reindexing cause downtime?

No. `forceReindex` uses zero-downtime collection aliases. A new versioned
collection is built in the background while search continues on the current one.
When indexing completes, the alias is switched atomically. Search is available
100% of the time during reindexing.

### How do I know when indexing is complete?

The MCP server returns a success response with statistics (files indexed, chunks
created, time elapsed). You can also check status anytime with
`get_index_status`.

### I accidentally cancelled the request. Is my indexing lost?

No worries! Indexing continues in the background until completion. Check
progress with `get_index_status`. Already processed chunks are saved via
checkpointing.

### How do I stop indexing?

Find and kill the process:

```bash
ps aux | grep tea-rags
kill -9 <PID>
```

### How do I resume interrupted indexing?

Run `index_codebase` again without `--force`. An interrupted first index
continues in the same unaliased collection; the alias is created only when
that run finishes. `--force` starts a new generation. After the alias exists,
a later run processes the remaining changes.

### Where are cache snapshots and logs stored?

All data is stored in `~/.tea-rags/`:

- `snapshots/` -- file hash snapshots for incremental indexing
- `git-blame/`, `git-discovery/`, `file-churn-discovery/`, `file-lifetime/` -- git history caches
- `logs/` -- debug logs (when `DEBUG=1`)

### How do I enable MCP logging?

Run your agent with the DEBUG variable:

```bash
DEBUG=1 claude
```

Or add `DEBUG=true` to your MCP server configuration in `env` section.
