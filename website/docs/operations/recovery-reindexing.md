---
title: "Recovery & Reindexing"
sidebar_position: 3
---

# Recovery & Reindexing

Procedures for recovering from bad state and choosing the right reindex strategy. The guiding principle: **zero-downtime whenever possible, destructive only when necessary**.

## Reindex Modes

| Mode | Tool call | Downtime | When to use |
|------|-----------|----------|-------------|
| **Incremental** | `index_codebase` (no flags) | None | Default after code changes. `index_codebase` auto-detects an existing collection and processes only added/modified/deleted files via snapshot diff — no separate tool needed. |
| **Seeded first index** | `index_codebase` on a new git worktree (no flags) | None | Automatic when another working tree of the repository is indexed with the same stamps: its index is cloned, only differing files are embedded, git signals are rebuilt in the background. Opt out with `seedFromWorktree: false` / `--no-worktree-seed`. See [Worktree Indexes](/usage/advanced/worktree-indexes#automatic-seeding-on-first-index). |
| **Recompute enrichment** | `tea-rags index-codebase --force-enrichments <scope>` | None | Additive drift in enrichment-owned payload (`git.*`, `codegraph.*`). Rewrites payload in place — no re-embedding, chunk ids unchanged, minutes rather than hours. |
| **Scoped force (in place)** | `tea-rags index-codebase --force --test-file only` (or `--path-pattern`, `--languages`, `--file-extension`, `--files`); MCP `forceReindex: true` plus `testFile` / `pathPattern` / `languages` / `fileExtension` / `files` | None | A chunk-set change that touched only some files — e.g. a test-chunking revision. Re-chunks and re-embeds just the selected files on the live collection; every other point keeps its id and payload. See [Scoped force](#scoped-force--re-chunk-a-file-set-in-place). |
| **Force (zero-downtime)** | `index_codebase` with `forceReindex: true` | None | Model change, chunk-set drift (grammar, chunking, chunk size), suspected index corruption. New collection built alongside the old one; alias swaps on success. |
| **Destructive** | `clear_index` then `index_codebase` | **Yes** — search unavailable during rebuild | Only when force reindex isn't enough (e.g. embedding provider unreachable and you want to start clean). **Requires explicit user confirmation**. |

For the plugin-first workflow, the equivalents are:

- `/tea-rags:index` — handles both not-indexed and incremental cases
- `/tea-rags:force-reindex` — zero-downtime rebuild (search stays up)

## Decision Tree

```
Symptom: stale results / missing new files
  → index_codebase  (incremental by default — diffs the snapshot)

Symptom: drift report names a command
  → run the command the report names (it is already the cheapest one)
    additive, enrichment-owned keys → --force-enrichments <scope>
    chunk-set drift in a declared file set → --force --test-file only (etc.)
    chunk-set drift / wrong embedding model → index_codebase forceReindex=true
  (force is zero-downtime; old alias stays live during rebuild)

Symptom: indexing itself is stuck / corrupted marker
  → check get_index_status — is indexingInProgress=true?
    YES → wait OR restart MCP server (marker clears on restart)
    NO  → index_codebase forceReindex=true

Symptom: INGEST_SNAPSHOT_CORRUPTED
  → rm -r ~/.tea-rags/snapshots/{collection}/
  → index_codebase forceReindex=true

Symptom: INFRA_QDRANT_UNAVAILABLE persistent
  → fix Qdrant first (see Failure Model)
  → index not touched; retry index_codebase after

Symptom: everything broken, want fresh start
  → clear_index (ASK USER FIRST — irreversible)
  → index_codebase
```

## Scoped force — re-chunk a file set in place

`--force` with any file filter does not build a new collection. It runs the
incremental pipeline with the selected files forced into its work set: their
points are deleted and replaced by freshly chunked and embedded ones, git and
codegraph enrichment reruns for those files only, and every other point keeps
its id, vector and payload.

```bash
# Re-chunk every test file (the same classification as the search testFile filter)
tea-rags index-codebase --project myapp --force --test-file only

# Re-chunk Ruby specs only
tea-rags index-codebase --project myapp --force --languages ruby --path-pattern 'spec/**'

# Re-chunk two named files
tea-rags index-codebase --project myapp --force --files lib/a.rb,lib/b.rb
```

| Flag (CLI)            | MCP param       | Selects                                                                |
| --------------------- | --------------- | ---------------------------------------------------------------------- |
| `--test-file only\|exclude` | `testFile`      | test files only, or everything but test files                          |
| `--path-pattern <glob>` | `pathPattern`   | picomatch over the relative path; a leading `!` negates                |
| `--languages <list>`  | `languages`     | files of these languages                                               |
| `--file-extension <list>` | `fileExtension` | files with these extensions (`.rb` or `rb`)                            |
| `--files <list>`      | `files`         | exactly these project-relative paths                                   |

Filters combine as a conjunction. Only files already in the index are
selected; new and deleted files are handled by the same run the way an
incremental run handles them. The filters require `--force` and cannot be
combined with `--force-enrichments`. The project must already be indexed.

The run is crash-safe. The selected files are marked stale in the snapshot
before any point is deleted, so if the run dies part-way, the next run (a plain
incremental or the auto-update watcher) re-chunks whatever it did not finish.

After a successful scoped run, the language-version stamps advance only for the
chunk-set bumps the selection fully covered. A run narrower than the bump — or
one that names explicit `--files` — claims nothing, and the drift report keeps
naming the remaining work. See
[Drift Detection](/operations/drift-detection#remedies-and-their-cost).

:::caution Changed in this release
`--force --languages <lang>` used to build a new collection containing only
those languages. It now re-chunks those languages' files in place and leaves
everything else untouched.
:::

## Zero-Downtime Force Reindex — How It Works

When you run `index_codebase` with `forceReindex: true`:

1. A **new versioned collection** is created with the target embedding model + current schema version (`{name}_{model}_{schemaV}`).
2. Indexing populates the new collection while the **alias still points at the old one** — search traffic is unaffected.
3. On successful completion, the alias atomically switches to the new collection.
4. The old collection is no longer pointed at by the alias, so the orphan sweep (`cleanupOrphanedVersions` in `alias-cleanup.ts`) deletes it — together with its codegraph database — unless a live run is still building it.
5. A fresh snapshot is written for future incremental runs.

If the rebuild fails, the alias stays on the old collection and the new one is cleaned up. Your search never saw a broken index.

## Interrupted first index

A first index creates the collection alias only when the run finishes. Until
then the points live in an unaliased physical collection (`<alias>_vN`). The
next `tea-rags index-codebase` or `index_codebase` **without** `--force` adopts
that collection and continues it: files already stored are kept, and the run
ingests what is still missing or has changed. The alias is still created only
when the run finishes.

`--force` does not resume that collection. It starts a new generation.

A generation whose heartbeat is still live is refused with
`INGEST_INDEXING_IN_PROGRESS`. When two unfinished generations both have resume
checkpoints, TeaRAGs does not pick one; that run allocates a new generation
instead. The checkpoint directory is `snapshots/<alias>.resume/<physical>/`,
beside the sharded snapshot, not inside it.

## Resuming Interrupted Indexing

Indexing is **checkpoint-based**. If the process dies mid-run:

1. **Do nothing at first** — when you run `index_codebase` again, `ReindexPipeline#checkForCheckpoint` (at `src/core/domains/ingest/operations/reindexing.ts`) detects the partial marker and resumes from the last committed batch.
2. Chunks already embedded and upserted are not re-processed. Embedding cost = what's left, not the whole codebase.
3. If resume fails (corrupted marker, older version mismatch), the error code will direct you to `forceReindex: true`.

The same mechanism handles "I accidentally cancelled" scenarios — the CLI returning doesn't mean indexing stopped. Check `get_index_status` to confirm background progress.

A run that was killed outright (`SIGKILL`, OOM) rather than exiting cleanly is
detected as soon as the recorded process is confirmed dead, so `get_index_status`
reports `stale_indexing` immediately instead of waiting out the heartbeat
window. The next `index_codebase` call is admitted right away — it takes over
the dead run's lock and reclaims its unfinished, never-promoted build version
in the same pass, instead of refusing with `INGEST_INDEXING_IN_PROGRESS`
against a marker whose writer no longer exists.

## Index Holes — Files Without Points

An **index hole** is a file the snapshot lists as indexed that holds no points
in Qdrant, while being neither a deliberate skip (secrets gate, compiled bundle,
blank file) nor quarantined. `get_index_status` and the `index-codebase --json`
result report the count as `indexHoles`.

Every incremental run repairs them: when the count is above zero, the run lists
the stored paths, marks each hole stale in the snapshot and re-chunks it as a
modified file. Nothing to do by hand — run `index_codebase` (or
`tea-rags index-codebase --project <alias>`) and the holes are re-embedded.

### Indexes built with 1.51.2 or earlier on a slow embedder

Up to 1.51.2 a chunk the pipeline refused under backpressure was dropped
silently once a 30-second wait timed out
([#10](https://github.com/artk0de/TeaRAGs-MCP/issues/10)). It happens when
embedding is slow enough to keep the queue full for longer than that — a CPU
build of Ollama or llama-server, an overloaded GPU host. A run still exited
with `"status": "indexed"`.

Such an index has two kinds of damage:

- **Whole files without points** — reported as `indexHoles` and repaired by
  the next incremental run, as above.
- **Files that kept only some of their chunks** — not visible to `indexHoles`,
  which counts files, and not repaired automatically: nothing records how many
  chunks a file should have. On a measured Markdown corpus these were about as
  many files as the whole-file holes.

If an index was built under those conditions, rebuild it once after upgrading:

```bash
tea-rags index-codebase --project <alias> --force
```

The rebuild runs in the background behind the alias, so search keeps working
until it completes.

## Schema Drift Recovery

Payload-key drift is one axis of a broader check that also watches language versions, the indexing environment and the commit the index was built from, and the report it produces already names the single cheapest command that repairs every finding — run that rather than reaching for `forceReindex: true`. What each axis compares, how to read a report and what each remedy costs: [Drift Detection](/operations/drift-detection).

Drift never triggers a reindex on its own, so you pick when to pay the cost. Breaking drift is the exception that needs nothing from you: when a new version requires new Qdrant indexes, the schema migrator (`SchemaMigrator`) detects it and the migration runs during the next indexing call, with no data loss. A freshly built collection needs none of this: `SchemaManager#initializeSchema` creates every current index upfront and stamps the collection at the latest schema version.

## Snapshot Hygiene

Snapshots live at `~/.tea-rags/snapshots/` (sharded for large repos). They store file-content hashes used for incremental diff. Safe operations:

- **Delete a snapshot** — only together with a force reindex. An incremental run without its snapshot fails with `INGEST_SNAPSHOT_MISSING`, so run `index_codebase` with `forceReindex: true` next. Use after `INGEST_SNAPSHOT_CORRUPTED`.
- **Move to new machine** — copy the matching snapshot alongside the Qdrant data to skip reindexing on the new host.

Unsafe operations:

- Do **not** edit snapshot JSON manually — the next run will mis-diff and miss real changes.
- Do **not** mix snapshots across different embedding models — the dimensions won't match; force reindex first.

## Destructive Operations — Explicit Confirmation Required

Three tools **irreversibly delete data**. Agents must always ask before calling them:

| Tool | What it kills |
|------|---------------|
| `clear_index` | All chunks, git enrichment, snapshots for this codebase |
| `delete_collection` | A named Qdrant collection and all its points |
| `delete_documents` | Specific points from a collection |

The system enforces the protocol via the resource `tea-rags://schema/overview`, which carries the warning. Agents should:

1. Surface the exact operation and scope to the user ("This will delete the `code_a3f82b91` collection — 82k chunks, irreversible.")
2. Wait for explicit confirmation.
3. Only then execute.

Re-indexing a million-LOC codebase takes 10–60 minutes depending on provider. Don't destroy without a reason.

## Cross-Session Safety

When multiple sessions work on the same repo (e.g. two Claude Code windows), the indexing marker prevents races:

- First session starts indexing → writes marker.
- Second session calls `index_codebase` → reads marker, returns early saying another indexer is running.
- First session finishes → marker cleared → second session's next call proceeds as incremental.

**Never `clear_index` to "break through" a conflict**. That's the scenario the marker exists to prevent. Instead, `get_index_status` to see who's indexing, wait, or restart the MCP server if you believe the marker is stale (e.g. the first session crashed).

## Cache & Storage Layout

All TeaRAGs state lives under `~/.tea-rags/`:

```
~/.tea-rags/
├── qdrant/                    # Embedded Qdrant data (if used)
│   ├── collections/           # Vector data
│   ├── daemon.pid             # Current daemon PID
│   ├── daemon.port            # HTTP port
│   └── daemon.refs            # Active reference count
├── snapshots/                 # File-hash snapshots per collection
│   ├── {collection}/          # Sharded file hashes
│   └── {collection}.stats.json # Percentile thresholds
├── git-blame/, git-discovery/, file-churn-discovery/, file-lifetime/  # Git history caches
├── codegraph/                 # Call-graph databases
├── registry.json              # Project aliases and settings
├── onnx-calibration.json      # GPU batch-size calibration for ONNX
└── logs/                      # DEBUG=1 logs
```

**When in doubt**, deleting `~/.tea-rags/` and re-running `index_codebase` is always safe — you'll lose the index and the project aliases with their settings (`registry.json`), and start from scratch.

## Related

- [Failure Model](/operations/failure-model) — philosophy behind error surfaces
- [Performance Diagnostics](/operations/performance-diagnostics) — is the index healthy?
- [Indexing Pipeline](/architecture/indexing-pipeline) — what `index_codebase` does under the hood (incremental snapshot diff)
