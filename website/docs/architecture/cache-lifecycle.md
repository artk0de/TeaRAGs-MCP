---
title: Cache Lifecycle
sidebar_position: 6
---

# Cache Lifecycle

TeaRAGs keeps **six distinct caches** in play during normal operation. They differ in what they store, when they invalidate, and what the cost of a miss is. This page catalogs them so you know what's safe to delete when things look stale.

## Cache Catalog

| Cache | Storage | Key | Invalidation | Cost of a miss |
|-------|---------|-----|--------------|----------------|
| **Qdrant vectors** | `~/.tea-rags/qdrant/storage/` (embedded) or external Qdrant | Point ID | `clear_index` or collection drop | Full reindex (minutes–hours) |
| **Snapshots** | `~/.tea-rags/snapshots/{collection}.json` | Collection name | Mismatching file hash on reindex | Next reindex treated as full |
| **Git enrichment cache** | Process memory | Repo cache key + HEAD SHA | HEAD changes OR process restart | Re-read git history (seconds per repo) |
| **StatsCache** (percentile thresholds) | Memory + `~/.tea-rags/snapshots/{collection}.stats.json` | Collection alias + language + scope | Stats recompute after enrichment; explicit `refreshStatsByCollection` | Re-scan Qdrant for percentiles (~1s per language) |
| **ONNX calibration** | `~/.tea-rags/onnx-calibration.json` | Hardware fingerprint + model | Different model or device | GPU probe at startup (~3–10s) |
| **Qdrant daemon state** | `~/.tea-rags/qdrant/daemon.{pid,port,refs}` | Process-level | Daemon termination | Respawn daemon (~2s) |

## Qdrant Vectors — The Primary Cache

The Qdrant collection itself is the canonical store for everything searchable. Deleting it means redoing embeddings — the most expensive operation in the system. Safe operations:

- **Collection alias swap** — zero-downtime rebuild. Old collection remains until the new one succeeds.
- **Single-point delete** — via `delete_documents` on specific IDs. Rare; normally the reindex diff handles this.

Unsafe (destroys data):

- Directly removing `~/.tea-rags/qdrant/storage/` — bypasses the daemon and can corrupt state
- `delete_collection` — irreversible; requires explicit user confirmation

## Snapshots — Incremental Reindex State

A snapshot is a JSON (or sharded JSON for large repos) of `{ filePath: contentHash }` for every indexed file. It lives next to the collection, keyed by collection name. See `src/core/domains/ingest/sync/snapshot/sharded-snapshot.ts`.

**Lifecycle:**

1. Written **after** successful indexing (never before — crashed runs don't poison it).
2. Read on next `index_codebase` run to diff against current working tree → `{added, modified, deleted}`.
3. Re-written at the end of that reindex.

**Safe to delete.** The next run becomes a full reindex instead of incremental — no data loss, just time cost.

**Invalidation triggers:**

- User deletes the file
- Content hashes don't match on diff (no "poisoning" possible — a mismatch means we reindex that file)
- Embedding model changes (tracked separately via collection naming)

## Git Enrichment Cache — HEAD-Keyed

Git enrichment is the second-most expensive operation. `GitEnrichmentCache` (`src/core/domains/trajectory/git/infra/cache.ts`) holds per-file churn data and per-chunk churn overlays in process memory, each entry stamped with the `HEAD SHA` it was read at:

- A lookup returns the cached entry only while the repository's current `HEAD` equals the stamped SHA; a new commit makes the entry miss and the next enrichment re-reads history.
- There is no on-disk layer — the cache is dropped on process restart.

**Safe to restart.** The next enrichment re-reads git history (bounded by `TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS`). On a small repo, that's seconds; on a monorepo, up to a minute.

## StatsCache — Percentile Thresholds

`StatsCache` (`src/core/adapters/filesystem/stats-cache.ts`) holds per-collection percentile thresholds used for signal labels (`low`/`typical`/`high`/`extreme`). Scoped by `(language, signal, source|test)`.

The file of a `recipes` collection may also hold that collection's [similarity thresholds](/usage/advanced/recipes#thresholds), the vectors of its `when` lines, and the area and tags of its recipes. The vectors take about 4 KB per line. A file without the thresholds or the vectors stays valid, and the collection answers uncalibrated. Only an index run computes them, so deleting the file leaves the collection uncalibrated until the next run.

**Lifecycle:**

1. Computed lazily on first search that asks for labels
2. Persisted to `~/.tea-rags/snapshots/{collection}.stats.json` and held in memory by the running server
3. Recomputed when:
   - Enrichment finishes for a collection (indexing / reindex)
   - Schema drift detected
   - `IndexingOps#refreshStatsByCollection` is called explicitly

Cost of a miss: a scroll over all points per signal — roughly 1s for a typical codebase, seconds-to-minutes for very large ones.

**Safe to delete** the stats file — percentiles are re-computed from Qdrant, which holds the underlying data. A recompute always writes under the collection's public alias, so `get_index_metrics` reads the same file.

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
- Hardware change → manual delete (file isn't machine-fingerprinted precisely)

**Safe to delete.** Startup will re-probe in ~3–10 seconds.

## Qdrant Daemon State — Process Refcounting

The embedded Qdrant daemon uses three files for cross-process coordination:

- `~/.tea-rags/qdrant/daemon.pid` — current daemon PID
- `~/.tea-rags/qdrant/daemon.port` — HTTP port it's listening on
- `~/.tea-rags/qdrant/daemon.refs` — live ref count on the first line, then one holder PID per line (MCP servers and CLI commands)

**Lifecycle:**

1. First `tea-rags` process finds no daemon → spawns one, writes all three files, `refs=1`.
2. Second process finds files → attaches to existing daemon, `refs=2`.
3. On release or process exit, the process removes its PID. A process that crashes or is killed by a signal leaves its PID behind; it is pruned on the next read because the PID is no longer alive. When no live holder remains, daemon waits 30s then exits (configurable).

A bare integer written by an older build carries no PIDs, so it cannot be pruned and holds the daemon until it respawns.

**Invalidation (stale files):** if the daemon crashed, `pid` may point to a dead process. Safe to delete all three files and restart TeaRAGs — next startup spawns a fresh daemon.

## When Caches Conflict

Cache consistency is maintained by **versioned collection generations** (`{alias}_v{N}`, reached through the alias). Cascading implications:

- Force reindex (for example after changing the embedding model) → new generation; the alias switches over once it is complete and the old one is deleted
- Schema version bump → SchemaManager migrates indexes automatically
- Clear everything: `rm -rf ~/.tea-rags/` and restart. No data outside this directory depends on these caches.

## Related

- [Data Model → Schema Versioning](/architecture/data-model#schema-versioning) — how the version cascades into collection names
- [Recovery & Reindexing](/operations/recovery-reindexing) — procedures when caches misbehave
- [Indexing Pipeline](/architecture/indexing-pipeline) — where caches read and write in the pipeline
- [Git Enrichment Pipeline](/architecture/git-enrichment-pipeline) — git enrichment cache detail
