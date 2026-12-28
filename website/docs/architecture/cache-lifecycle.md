---
title: Cache Lifecycle
sidebar_position: 6
---

# Cache Lifecycle

TeaRAGs keeps several distinct caches in play during normal operation. They differ in what they store, when they invalidate, and what the cost of a miss is. This page catalogs them so you know what's safe to delete when things look stale.

## Cache Catalog

| Cache | Storage | Key | Invalidation | Cost of a miss |
|-------|---------|-----|--------------|----------------|
| **Qdrant vectors** | `~/.tea-rags/qdrant/` (embedded) or external Qdrant | Point ID | `clear_index` or collection drop | Full reindex (minutes–hours) |
| **Snapshots** | `~/.tea-rags/snapshots/{collection}/` (sharded) | Collection name | Mismatching file hash on reindex | Incremental runs fail with `INGEST_SNAPSHOT_MISSING` until a force reindex |
| **Git enrichment cache** | Process memory | Repo root + HEAD SHA | HEAD changes OR process restart | Rebuild from the git history stores |
| **Git history stores** | `~/.tea-rags/{git-blame,git-discovery,file-churn-discovery,file-lifetime}/` | Repository identity (shared by its worktrees), plus HEAD SHA or blob id | HEAD moves; `.mailmap` changes | Re-read git history (seconds to a minute per repo) |
| **StatsCache** (percentile thresholds) | Memory + `~/.tea-rags/snapshots/{collection}.stats.json` | Collection alias | Rewritten by every index run and when enrichment completes | No labels or collection bounds until the next index run |
| **ONNX calibration** | `~/.tea-rags/onnx-calibration.json` | Model (with its device) | Different model or device | GPU probe at startup (~3–10s) |
| **Qdrant daemon state** | `~/.tea-rags/qdrant/daemon.{pid,port,refs,started_at}` | Process-level | Daemon termination | Respawn daemon (~2s) |

## Qdrant Vectors — The Primary Cache

The Qdrant collection itself is the canonical store for everything searchable. Deleting it means redoing embeddings — the most expensive operation in the system. Safe operations:

- **Collection alias swap** — zero-downtime rebuild. Old collection remains until the new one succeeds.
- **Single-point delete** — via `delete_documents` on specific IDs. Rare; normally the reindex diff handles this.

Unsafe (destroys data):

- Directly removing `~/.tea-rags/qdrant/` — bypasses the daemon and can corrupt state
- `delete_collection` — irreversible; requires explicit user confirmation

## Snapshots — Incremental Reindex State

A snapshot is a directory of sharded JSON (`meta.json` plus `shard-NN.json`) holding the content hash and file metadata of every indexed file, keyed by collection name. See `src/core/domains/ingest/sync/snapshot/sharded-snapshot.ts`.

**Lifecycle:**

1. Written **after** successful indexing (never before — crashed runs don't poison it).
2. Read on next `index_codebase` run to diff against current working tree → `{added, modified, deleted}`.
3. Re-written at the end of that reindex.

**Deleting it costs a full reindex.** No data is lost, but an incremental run over an existing collection cannot start without its snapshot: it fails with `INGEST_SNAPSHOT_MISSING`. Run `index_codebase` with `forceReindex: true` to rebuild both.

**Invalidation triggers:**

- User deletes the file
- Content hashes don't match on diff (no "poisoning" possible — a mismatch means we reindex that file)
- Embedding model changes (tracked separately via collection naming)

## Git Enrichment Cache — HEAD-Keyed

Git enrichment is the second-most expensive operation. `GitEnrichmentCache` (`src/core/domains/trajectory/git/infra/cache.ts`) holds per-file churn data and per-chunk churn overlays in process memory, each entry stamped with the `HEAD SHA` it was read at:

- A lookup returns the cached entry only while the repository's current `HEAD` equals the stamped SHA; a new commit makes the entry miss and the next enrichment re-reads history.
- The cache itself is dropped on process restart.

Below it, four on-disk stores under `~/.tea-rags/` keep the expensive git reads across restarts: `git-blame/` (blame lines per file, reused while the file's blob id is unchanged), `git-discovery/` (commits and the files they touch, for chunk churn), `file-churn-discovery/` (per-file churn history) and `file-lifetime/` (first and last commit times). They are keyed by the repository, so linked worktrees share them.

**Safe to delete.** A missing or invalid store is rebuilt silently: the next enrichment re-reads git history (bounded by `TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS`). On a small repo, that's seconds; on a monorepo, up to a minute.

## StatsCache — Percentile Thresholds

`StatsCache` (`src/core/adapters/filesystem/stats-cache.ts`) holds per-collection percentile thresholds used for signal labels (`low`/`typical`/`high`/`extreme`). Scoped by `(language, signal, source|test)`.

The file of a `recipes` collection may also hold that collection's [similarity thresholds](/usage/advanced/recipes#thresholds), the vectors of its `when` lines, and the area and tags of its recipes. The vectors take about 4 KB per line. A file without the thresholds or the vectors stays valid, and the collection answers uncalibrated. Only an index run computes them, so deleting the file leaves the collection uncalibrated until the next run.

**Lifecycle:**

1. Computed by `IndexingOps#refreshStatsByCollection` at the end of every index run, a run that found no changes included, and again when enrichment completes; a `--force-enrichments` run computes them once, after the recompute, even when the recompute fails
2. Persisted to `~/.tea-rags/snapshots/{collection}.stats.json`, one file per collection
3. Loaded into memory by the server on the first search, and reloaded once another process rewrites the file
4. Backfilled at search time only when a signal needs a percentile the file does not carry yet

Cost of a miss: a scroll over all points per signal — roughly 1s for a typical codebase, seconds-to-minutes for very large ones.

**Safe to delete** the stats file — the next index run re-computes percentiles from Qdrant, which holds the underlying data. Until then results carry no labels and normalization falls back to the default bounds. A recompute always writes under the collection's public alias, so `get_index_metrics` reads the same file.

## ONNX Calibration — Hardware-Specific

The ONNX embedding daemon runs a GPU batch-size probe at first startup to find the optimal batch for *this machine*. Results cache to `~/.tea-rags/onnx-calibration.json`:

```json
{
  "models": {
    "jinaai/jina-embeddings-v2-base-code-fp16": { "device": "webgpu", "batchSize": 64 }
  }
}
```

**Invalidation:**

- Different model → its own entry; the other models keep theirs
- Different device → the model's entry is replaced
- Hardware change → manual delete (the file records the model and device, not the machine)

**Safe to delete.** Startup will re-probe in ~3–10 seconds.

## Qdrant Daemon State — Process Refcounting

The embedded Qdrant daemon uses these files for cross-process coordination:

- `~/.tea-rags/qdrant/daemon.pid` — current daemon PID
- `~/.tea-rags/qdrant/daemon.port` — HTTP port it's listening on
- `~/.tea-rags/qdrant/daemon.refs` — live ref count on the first line, then one holder PID per line (MCP servers and CLI commands)
- `~/.tea-rags/qdrant/daemon.started_at` — when the daemon was spawned

**Lifecycle:**

1. First `tea-rags` process finds no daemon → spawns one, writes all of them, `refs=1`.
2. Second process finds files → attaches to existing daemon, `refs=2`.
3. On release or process exit, the process removes its PID. A process that crashes or is killed by a signal leaves its PID behind; it is pruned on the next read because the PID is no longer alive. When no live holder remains, daemon waits 30s then exits.

A bare integer written by an older build carries no PIDs, so it cannot be pruned and holds the daemon until it respawns.

**Invalidation (stale files):** if the daemon crashed, `pid` may point to a dead process. The next startup detects that and spawns a fresh daemon; deleting the `daemon.*` files by hand is safe too.

## When Caches Conflict

Cache consistency is maintained by **versioned collection generations** (`{alias}_v{N}`, reached through the alias). Cascading implications:

- Force reindex (for example after changing the embedding model) → new generation; the alias switches over once it is complete and the old one is deleted
- Schema version bump → `SchemaMigrator` migrates indexes on the next indexing run
- Clear everything: `rm -rf ~/.tea-rags/` and restart. No data outside this directory depends on these caches, but the directory also holds `registry.json` — project aliases and their settings are lost with it.

## Related

- [Data Model → Schema Versioning](/architecture/data-model#schema-versioning) — how the version cascades into collection names
- [Recovery & Reindexing](/operations/recovery-reindexing) — procedures when caches misbehave
- [Indexing Pipeline](/architecture/indexing-pipeline) — where caches read and write in the pipeline
- [Git Enrichment Pipeline](/architecture/git-enrichment-pipeline) — git enrichment cache detail
