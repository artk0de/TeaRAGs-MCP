---
title: Indexing Pipeline
sidebar_position: 4
---

# Indexing Pipeline

import MermaidTeaRAGs from '@site/src/components/MermaidTeaRAGs';

The indexing pipeline converts a codebase directory into a populated Qdrant collection. It runs in two flavours — **full index** (first time, or `forceReindex: true`) and **incremental reindex** (subsequent runs) — both built on the same stages.

For the payload written per chunk, see [Data Model](/architecture/data-model). For how `git.*` signals are computed *after* chunks land in Qdrant, see [Git Enrichment Pipeline](/architecture/git-enrichment-pipeline).

## High-Level Flow

<MermaidTeaRAGs>
{`
flowchart LR
    User[👤 index_codebase] --> Facade
    subgraph ingest["🍵 IngestFacade"]
        Facade[🧠 orchestrate<br/><small>provider + collection + pipeline</small>]
    end

    subgraph pipe["📦 IndexPipeline"]
        Scan[🔍 FileScanner<br/><small>.gitignore + .contextignore</small>]
        Setup[🗄️ setupCollection<br/><small>create · alias · snapshot</small>]
        Process[⚙️ processAndTrack<br/><small>ChunkPipeline workers</small>]
        Alias[🔀 finalizeAlias<br/><small>zero-downtime switch</small>]
        Snap[💾 saveSnapshot]
    end

    Facade --> Scan --> Setup --> Process --> Alias --> Snap

    subgraph chunk["ChunkPipeline"]
        Chunker[✂️ AST chunker<br/><small>per-language hooks</small>]
        Embed[✨ Embedding provider<br/><small>ONNX/Ollama/OpenAI/...</small>]
        Upsert[📥 batch upsert<br/><small>dense + sparse</small>]
        Chunker --> Embed --> Upsert
    end
    Process -.spawns.-> chunk

    Upsert -.on batch.-> Enrich[🧬 EnrichmentCoordinator<br/><small>git metadata · async</small>]
    Enrich --> Qdrant[(🗄️ Qdrant)]
    Upsert --> Qdrant
`}
</MermaidTeaRAGs>

Indexing returns as soon as dense chunks are stored. Git enrichment continues in the background and populates `git.*` payload asynchronously — search works immediately, trajectory-aware signals come online shortly after.

## Stages

### 1. Scan

`FileScanner` walks the codebase root and yields file paths. It reads:

- `.gitignore` — standard git ignore rules
- `.contextignore` — TeaRAGs-specific overrides (e.g. exclude generated code)
- `--ignorePatterns` — per-call overrides from the `index_codebase` tool
- Language heuristics — binary files, lockfiles, and `dist/`/`build/` folders skipped by default

By default, sub-collections share the project scan. A sub-collection with
[`includeIgnored: true`](/config/project-config-dir#including-git-ignored-files)
walks its matching paths separately so it can reach Git-ignored directories.
The scanner keeps the context rules and gives enrichment the same filter.

**Output:** `FileList` — absolute paths, totals, per-extension counts.

### 2. Setup Collection

`IndexPipeline.setupCollection` runs for a first index or a `forceReindex` (an existing index without `forceReindex` goes through the incremental path below instead). It:

- **Resumes** an unfinished first index — when the alias was never published, it keeps writing the physical collection that already holds the points, unless `forceReindex` asks for a fresh one.
- **Creates a fresh generation** — a new versioned collection `{alias}_v{N}`. The version comes from what Qdrant reports (the current alias target plus any leftover versioned collections), never from the snapshot, and is claimed through a lease so two concurrent force runs cannot take the same version.
- **Cleans up** orphaned versioned collections (and their codegraph database files) left by earlier crashed runs before creating the new one.
- **Initializes the schema** — [`SchemaManager`](/architecture/data-model#schema-versioning) creates the payload indexes on the new collection and stamps its schema metadata.

An existing plain collection that is not yet an alias is migrated to the alias layout the same way: the new generation is built, then `finalizeAlias` switches the alias onto it. The **snapshot** of file hashes is saved in stage 5, after the alias switch.

### 3. Process (Chunk → Embed → Upsert)

`IndexPipeline.processAndTrack` streams files through the `ChunkPipeline` worker pool. Inside the pipeline:

1. **Chunk** — AST-aware chunker splits code by language-specific hooks (Ruby uses `alwaysExtractChildren`, TypeScript uses `comment-capture` + `class-body-chunker`, etc.). Markdown is split by heading hierarchy.
2. **Build payload** — [`StaticPayloadBuilder`](/architecture/data-model#base--always-present) writes the base payload (content, relativePath, symbolId, imports, navigation, …).
3. **Embed** — the embedding provider (ONNX / Ollama / llama-server / OpenAI / Cohere / Voyage) computes a dense vector per chunk. The batch size and embed concurrency are owned by one `EmbeddingThroughputTuner` per run: it halves the batch size after a batch the server fails on size, hill-climbs toward the fastest measured size inside [`EMBEDDING_TUNE_MIN_BATCH_SIZE`, `EMBEDDING_TUNE_BATCH_SIZE`], then hill-climbs concurrency inside [1, `INGEST_PIPELINE_CONCURRENCY`] — 8 when the variable is unset — by measured aggregate throughput, and seeds the next run from the optimum stored in the registry. `EMBEDDING_TUNE_STATIC=true` disables it. A failed batch is isolated by bisection — each half is one embed call — so one poison chunk costs O(log n) calls, not one call per chunk.
4. **Sparse vectors** — when hybrid is enabled, BM25 token frequencies are computed alongside.
5. **Batch upsert** — dense + sparse + payload written to Qdrant in configurable batches. Concurrency follows the embed concurrency the tuner settled on (at most `INGEST_PIPELINE_CONCURRENCY`, or 8 when unset); `EMBEDDING_TUNE_STATIC=true` pins it to `INGEST_PIPELINE_CONCURRENCY` (default 1).

Each batch triggers `onBatchUpserted` → `EnrichmentCoordinator.onChunksStored`, queuing git enrichment **asynchronously** so indexing throughput isn't blocked by git log parsing.

### 4. Finalize Alias

Once all chunks are upserted, `finalizeAlias` atomically switches the public alias from the old collection (if any) to the new one. Search traffic sees zero downtime — clients query the alias, not the underlying collection name. The superseded collection is deleted after the switch. The one exception is the first run over a pre-alias plain collection: it is replaced by the alias with a brief (~100 ms) one-time gap.

### 5. Snapshot

A compact snapshot of file hashes is persisted to `~/.tea-rags/snapshots/{collection}/` (sharded JSON). Subsequent `index_codebase` calls diff the snapshot against the current working tree to find only-changed files.

## Incremental Reindex

`ReindexPipeline.reindexChanges` skips the full walk:

1. **Prepare context** — load snapshot, resolve collection via alias, reconcile any schema drift without re-embedding.
2. **Repair** — re-index files the previous index silently lost (index holes), and re-queue files that were quarantined as poison pills for another attempt.
3. **Diff files** — compare current hashes against snapshot → three lists: `added`, `modified`, `deleted`. Enrichment providers whose stored state is stale are repaired for the files they cover.
4. **Execute** — with nothing to do, the run finalizes immediately; with only deletions, it removes the deleted files' chunks without starting a chunk pipeline; otherwise `ParallelSynchronizer` runs `DeletionStrategy` (remove deleted/modified chunks) and a regular `ChunkPipeline` (index added/modified) concurrently on the same collection.
5. **Finalize** — refresh alias, save updated snapshot.

Incremental reindex is typically 10–100× faster than a full run because embedding (the dominant cost) only runs on changed files.

## Enrichment Handoff

The enrichment pipeline is structurally separate from indexing:

| Aspect | Indexing | Enrichment |
|--------|----------|------------|
| Trigger | `index_codebase` (full or incremental) | `onChunksStored` hook (after each batch) |
| Blocks return? | Yes — must finish before alias switch | No — async, continues after |
| Writes to | Base payload (content, structure) | `git.*` and `codegraph.symbols.*` payload via `batchSetPayload` |
| Failure mode | Aborts the index | Logged, chunk keeps base payload |

This separation means users get working search within seconds even on fresh indexes of millions-of-lines repos — ranking by trajectory signals just warms up in the background. Check status with `get_index_status`.

## Parallelism Summary

| Axis | Mechanism | Tuning |
|------|-----------|--------|
| File discovery | Sequential (IO-bound, fast) | — |
| Chunking | Pool of worker processes (default: up to 4) | `INGEST_TUNE_CHUNKER_POOL_SIZE` |
| Embedding | Provider batches + concurrency, both adapted per run | `EMBEDDING_TUNE_BATCH_SIZE` (ceiling), `EMBEDDING_TUNE_MIN_BATCH_SIZE` (floor), `INGEST_PIPELINE_CONCURRENCY` (hard ceiling; unset: 8), `EMBEDDING_TUNE_STATIC` |
| File-level concurrency | Files read and chunked at once by the full and incremental pipelines | `INGEST_TUNE_FILE_CONCURRENCY` |
| Qdrant upserts | Async batch queue | `QDRANT_TUNE_UPSERT_BATCH_SIZE` |
| Git blame (file phase) | Worker pool | `TRAJECTORY_GIT_BLAME_POOL_SIZE` |
| Git chunk churn | Worker pool of at most 4 threads | `TRAJECTORY_GIT_CHUNK_CONCURRENCY` (commits processed at once) |

See [Performance Tuning](/config/performance-tuning) for recommended values per hardware profile.

## Where Code Lives

| Stage | Source |
|-------|--------|
| Orchestration | `src/core/api/internal/facades/ingest-facade.ts` (`IngestFacade`) |
| Full index | `src/core/domains/ingest/operations/indexing.ts` (`IndexPipeline`) |
| Incremental | `src/core/domains/ingest/operations/reindexing.ts` (`ReindexPipeline`) |
| File scanning | `src/core/domains/ingest/pipeline/scanner.ts` (`FileScanner`) |
| Chunk pipeline | `src/core/domains/ingest/pipeline/chunk-pipeline.ts` (`ChunkPipeline`) |
| Chunker hooks | `src/core/domains/language/<lang>/chunking/` (hook contract in `src/core/contracts/types/chunker.ts`) |
| Payload builder | `src/core/domains/trajectory/static/provider.ts` |
| Enrichment hook | `src/core/domains/ingest/pipeline/enrichment/coordinator.ts` |
| Alias / snapshot | `src/core/domains/ingest/sync/`, `src/core/domains/ingest/infra/alias-cleanup.ts` |

## Related

- [Data Model](/architecture/data-model) — payload fields produced by this pipeline
- [Git Enrichment Pipeline](/architecture/git-enrichment-pipeline) — what runs after `onChunksStored`
- [Indexing Repositories](/usage/indexing-repositories) — user-facing guide with environment variables
