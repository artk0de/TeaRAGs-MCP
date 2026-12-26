/**
 * IndexPipeline - Full codebase indexing from scratch.
 *
 * Orchestrates: scan → collection setup → file processing → snapshot → marker.
 * File processing logic is delegated to FileProcessor.
 *
 * Uses versioned collections with aliases for zero-downtime reindexing:
 * - First index: creates `_v1` collection + alias
 * - Interrupted first index (no alias, no --force): resumes that `_vN`
 * - forceReindex: creates `_v(N+1)`, switches alias atomically, deletes old
 * - Migration: converts real collection to alias scheme
 */

import { readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

import { RELATIVE_PATH_EXACT_KEY } from "../../../contracts/relative-path-exact.js";
import type { CollectionAlias, PhysicalCollectionName } from "../../../contracts/types/collection-identity.js";
import { isDebug } from "../../../primitives/diagnostics/index.js";
import type { IndexOptions, IndexStats, ProgressCallback } from "../../../types.js";
import { IndexingAlreadyInProgressError, IndexingFailedError } from "../errors/index.js";
import {
  cleanupOrphanedVersions,
  discardFailedCollectionBuild,
  sweepCodegraphOrphans,
} from "../infra/alias-cleanup.js";
import { claimVersionedCollection } from "../infra/collection-build-lease.js";
import { HeartbeatGuard } from "../infra/heartbeat-guard.js";
import { OptimizerLifecycle } from "../infra/optimizer-lifecycle.js";
import {
  BaseIndexingPipeline,
  type ProcessingContext,
  type RoutedRegistryEntryFields,
  type ScannedRunFiles,
} from "../pipeline/base.js";
import { detectLanguage } from "../pipeline/chunker/language-config/index.js";
import {
  fullIndexRunSpec,
  type EnrichmentRunSpec,
  type StreamedEnrichmentRunInput,
} from "../pipeline/enrichment/run-spec.js";
import { sourceContentSkipReason } from "../pipeline/file-chunk-points.js";
import { processFiles } from "../pipeline/file-processor.js";
import { storeIndexingMarker } from "../pipeline/indexing-marker.js";
import { pipelineLog } from "../pipeline/infra/debug-log/index.js";
import { rebuildMigrationCorpus } from "../pipeline/migration-corpus.js";
import { migrationCollectionName } from "../pipeline/migration-files.js";
import type { FileScanner } from "../pipeline/scanner.js";
import {
  checkpointFromStoredPaths,
  FileStoreGate,
  FirstIndexResumeStore,
  hasLiveFirstIndexGeneration,
  loadFirstIndexGenerations,
  planResumeFiles,
  QuarantineStore,
  repoRelativePath,
  selectFirstIndexResume,
  SkippedFileStore,
  type ParallelFileSynchronizer,
} from "../sync/index.js";
import { SnapshotCleaner } from "../sync/snapshot/snapshot-cleaner.js";
import { computeNewVersion, findAliasTarget, resolvePhysicalCollection } from "./version-resolver.js";

/**
 * Result of collection setup phase.
 * Carries alias context needed for finalization.
 */
export interface SetupResult {
  /** Whether indexing should proceed */
  ready: boolean;
  /** Versioned collection name to index into (e.g. "code_abc_v2") */
  targetCollection: PhysicalCollectionName;
  /** Previous versioned collection (e.g. "code_abc_v1"), undefined on first index */
  previousCollection?: PhysicalCollectionName;
  /** New alias version number */
  aliasVersion: number;
  /** True if no previous version exists */
  isFirstIndex: boolean;
  /** True if migrating from a real collection to alias scheme */
  isMigration: boolean;
  /**
   * True when this run continues an unfinished first-index collection.
   * The alias is still created only at seal.
   */
  resumed?: boolean;
}

/**
 * Everything the ingest-and-seal leg of a full index needs from the stages
 * before it: the scanned corpus, the prepared versioned collection, the
 * hashing synchronizer (reused by `saveSnapshot`) and the processing context.
 */
interface IndexLegContext {
  files: string[];
  absolutePath: string;
  aliasCollectionName: CollectionAlias;
  setup: SetupResult;
  synchronizer: ParallelFileSynchronizer;
  ctx: ProcessingContext;
  quarantineStore: QuarantineStore;
  skippedFileStore: SkippedFileStore;
  /** Installed before ingest; persisted with the snapshot for the next run's flip check. */
  declaredTestFiles: readonly string[];
  modelInfo?: { model: string; contextLength: number; dimensions: number };
  /** A routed run's registry fields (bd tea-rags-mcp-fl2q.2); absent on an unrouted run. */
  routedEntry?: RoutedRegistryEntryFields;
}

/** Which provider's per-file store is asked about, and what it holds. */
export interface FileStoreCoverageQuery {
  providerKey: string;
  collectionName: string;
  storedPaths: ReadonlySet<string>;
}

/** Whether a run leaves the file out by its content; one that cannot be read is not known to be. */
async function isDroppedForContent(root: string, relPath: string): Promise<boolean> {
  const file = resolve(root, relPath);
  const code = await readFile(file, "utf-8").catch(() => undefined);
  return (
    code !== undefined && sourceContentSkipReason(file, relPath, code, detectLanguage(relPath), root) !== undefined
  );
}

/** A file an index run would record in a provider's per-file store, and the store lacks. */
export interface FileMissingFromStore {
  relPath: string;
  /** Why the last index run could not read or parse it. */
  failure?: string;
}

export class IndexPipeline extends BaseIndexingPipeline {
  /**
   * The files an index run of the tree would record in the per-file store of
   * `providerKey` and `storedPaths` lacks: the run's own walk, admission and
   * content gates, without its collection routes. `collectionName` owns the
   * quarantine the failures come from.
   */
  async listFilesMissingFromStore(
    absolutePath: string,
    { providerKey, collectionName, storedPaths }: FileStoreCoverageQuery,
  ): Promise<FileMissingFromStore[]> {
    const { files } = await this.scanProject(absolutePath);
    await this.installRunDeclaredTestFiles(absolutePath, { files, admittedFiles: files });
    const unstored = files
      .map((file) => relative(absolutePath, file).split(sep).join("/"))
      .filter((relPath) => !storedPaths.has(relPath));
    const storable = this.enrichment.filterStorableFiles(providerKey, unstored, absolutePath);
    if (storable.length === 0) return [];

    const quarantined = await new QuarantineStore(this.snapshotDir, collectionName).load();
    const missing: FileMissingFromStore[] = [];
    for (const relPath of storable) {
      const failure = quarantined.get(relPath)?.errorMessage;
      if (failure !== undefined) missing.push({ relPath, failure });
      else if (!(await isDroppedForContent(absolutePath, relPath))) missing.push({ relPath });
    }
    return missing;
  }

  async indexCodebase(
    path: string,
    options?: IndexOptions,
    progressCallback?: ProgressCallback,
    overrides?: { chunkSize?: number; modelInfo?: { model: string; contextLength: number; dimensions: number } },
  ): Promise<IndexStats> {
    const startTime = Date.now();
    const stats = this.initIndexStats();

    const collectionRun = options?.collectionRun;
    const { absolutePath, collectionName: aliasCollectionName } = await this.resolveContext(path, collectionRun);
    // A routed call sets its project's docs sub-collection files for every completion
    // it causes; a child's run, which carries none, clears them (bd tea-rags-mcp-u7z8h).
    if (collectionRun) this.enrichment.setSubCollectionDocFiles(absolutePath, collectionRun.subCollectionDocFiles);
    // Startup marker: the earliest per-event line a run emits. Everything
    // before PIPELINE_START (scan, qdrant setup, hashing) is a window where a
    // hang is otherwise invisible — the log simply goes quiet (2026-09-27: a
    // 45-minute stall with zero events).
    pipelineLog.step({ component: "IndexRun" }, "RUN_START", {
      collection: aliasCollectionName,
      path: absolutePath,
      force: options?.forceReindex === true,
    });
    // Held outside the try so the failure path knows which versioned collection
    // this run created and can discard it (bd tea-rags-mcp-8pymz).
    let build: SetupResult | undefined;

    try {
      const { scanned, scanner } = await this.scanAndReport(absolutePath, options, progressCallback);
      const { files } = scanned;
      // The migration corpus is the project's: a sub-collection run leaves it
      // to the main collection (bd tea-rags-mcp-fl2q.2).
      if (collectionRun?.route.kind !== "child") {
        await rebuildMigrationCorpus({
          root: absolutePath,
          codeCollection: aliasCollectionName,
          qdrant: this.qdrant,
          embeddings: this.embeddings,
          parse: this.deps.parseMigration,
          chunkSize: this.config.chunkSize,
          scanner,
          synchronizer: this.deps.createSynchronizer(absolutePath, migrationCollectionName(aliasCollectionName)),
        });
      }
      stats.filesScanned = files.length;
      if (collectionRun) stats.filesRouted = files.length;
      pipelineLog.step({ component: "IndexRun" }, "SCAN_COMPLETE", { files: files.length });

      // A routed run builds its collection even when the route took nothing:
      // the project run registers every declared collection (bd tea-rags-mcp-fl2q.2).
      if (
        files.length === 0 &&
        !collectionRun &&
        !(await this.qdrant.collectionExists(migrationCollectionName(aliasCollectionName)))
      ) {
        stats.durationMs = Date.now() - startTime;
        return stats;
      }

      const setup = await this.runQdrantSetupStage(
        aliasCollectionName,
        absolutePath,
        options,
        overrides?.modelInfo?.dimensions,
      );
      build = setup;
      /* v8 ignore next 7 -- defensive guard: facade handles exists-without-force via reindexChanges */
      if (!setup.ready) {
        stats.status = "failed";
        stats.durationMs = Date.now() - startTime;
        stats.errors?.push(
          `Collection already exists. Use forceReindex=true to re-index from scratch, or use reindexChanges for incremental updates.`,
        );
        return stats;
      }

      const quarantineStore = await this.openRunQuarantineStore(aliasCollectionName, options?.forceReindex === true);
      const skippedFileStore = await this.openRunSkippedFileStore(aliasCollectionName, options?.forceReindex === true);
      const { synchronizer, contentHashes } = await this.hashRunCorpus(absolutePath, aliasCollectionName, files);
      const declaredTestFiles = await this.installRunDeclaredTestFiles(absolutePath, scanned);

      const ctx = this.initProcessing(
        setup.targetCollection,
        absolutePath,
        scanner,
        overrides?.chunkSize,
        files.length,
        contentHashes,
      );
      // Embed-phase poison-pill isolation: an oversized chunk quarantines its
      // file instead of aborting the whole pass.
      ctx.chunkPipeline.setQuarantineStore(quarantineStore);

      // `return await`, not `return`: a rejected leg must land in the catch
      // below, which discards the failed build and wraps the error (bd 8pymz).
      return await this.executeIndexLeg(
        {
          files,
          absolutePath,
          aliasCollectionName,
          setup,
          synchronizer,
          ctx,
          quarantineStore,
          skippedFileStore,
          declaredTestFiles,
          modelInfo: overrides?.modelInfo,
          ...(collectionRun
            ? { routedEntry: { registryExtras: collectionRun.registryExtras, filesCount: files.length } }
            : {}),
        },
        stats,
        startTime,
        progressCallback,
      );
    } catch (error) {
      // The run is over and its versioned collection will never be promoted.
      // Discard it here rather than leaving it for the next run's lazy sweep,
      // which may be days away or never come — but only when the base name is
      // still served by something else, so an interrupted FIRST index keeps the
      // only data it has (bd tea-rags-mcp-8pymz).
      if (build?.ready) {
        await discardFailedCollectionBuild(
          this.qdrant,
          aliasCollectionName,
          build.targetCollection,
          this.codegraphRemover,
        );
      }
      this.wrapUnexpectedError(error, IndexingFailedError);
    } finally {
      const cleaner = new SnapshotCleaner(this.snapshotDir, aliasCollectionName);
      await cleaner.cleanupAfterIndexing();
    }
  }

  // ── Run stages ─────────────────────────────────────────

  private initIndexStats(): IndexStats {
    return {
      filesScanned: 0,
      filesIndexed: 0,
      chunksCreated: 0,
      durationMs: 0,
      status: "completed",
      errors: [],
    };
  }

  private async runQdrantSetupStage(
    aliasCollectionName: CollectionAlias,
    absolutePath: string,
    options: IndexOptions | undefined,
    dimensionsOverride: number | undefined,
  ): Promise<SetupResult> {
    // "qdrant-setup" stage (csyve) = collection exists-check / version bump /
    // create / schema init / alias bookkeeping before any chunk is ingested.
    const qdrantSetupStart = Date.now();
    const setup = await this.setupCollection(aliasCollectionName, absolutePath, options, dimensionsOverride);
    pipelineLog.addStageTime("qdrant-setup", Date.now() - qdrantSetupStart);
    pipelineLog.step({ component: "IndexRun" }, "QDRANT_READY", {
      collection: setup.targetCollection,
      ms: Date.now() - qdrantSetupStart,
    });
    return setup;
  }

  private async openRunQuarantineStore(
    aliasCollectionName: CollectionAlias,
    forceReindex: boolean,
  ): Promise<QuarantineStore> {
    // Poison-pill quarantine is bound to the base collection's snapshot dir.
    // A full reindex (forceReindex) wipes the slate; otherwise broken files
    // recorded on this pass are retried by the next reindex_changes.
    const quarantineStore = new QuarantineStore(this.snapshotDir, aliasCollectionName);
    if (forceReindex) {
      await quarantineStore.clearAll();
    }
    return quarantineStore;
  }

  /**
   * The deterministic-skip record, alias-keyed like the quarantine. A full
   * rebuild (forceReindex, schema drift) starts it empty: every file is
   * re-judged on this pass, so a stale verdict would only overstate the skips.
   */
  private async openRunSkippedFileStore(
    aliasCollectionName: CollectionAlias,
    forceReindex: boolean,
  ): Promise<SkippedFileStore> {
    const skippedFileStore = new SkippedFileStore(this.snapshotDir, aliasCollectionName);
    if (forceReindex) {
      await skippedFileStore.clearAll();
    }
    return skippedFileStore;
  }

  private async hashRunCorpus(
    absolutePath: string,
    aliasCollectionName: CollectionAlias,
    files: string[],
  ): Promise<{ synchronizer: ParallelFileSynchronizer; contentHashes: Map<string, string> }> {
    // The run's own hashes, for the enrichment providers to stamp onto their
    // per-file rows (bd tea-rags-mcp-o317j). This path has no `detectChanges`
    // to project them off, so it hashes the corpus itself — and the
    // synchronizer is held for `saveSnapshot`, which reuses the cached
    // result instead of hashing everything a second time. Without the stamp
    // every row lands NULL and the NEXT run repairs the entire corpus.
    const synchronizer = this.deps.createSynchronizer(absolutePath, aliasCollectionName);
    const hashesStart = Date.now();
    const contentHashes = await synchronizer.computeContentHashes(files);
    pipelineLog.step({ component: "IndexRun" }, "HASHES_COMPLETE", {
      files: files.length,
      ms: Date.now() - hashesStart,
    });
    return { synchronizer, contentHashes };
  }

  /**
   * Heartbeat + paused optimizer around ingest and the run's seal. `stats` is
   * the run's own object, mutated in place: `persist` hands it to
   * `saveSnapshot`, so a copy would desynchronise the snapshot from the result.
   */
  private async executeIndexLeg(
    leg: IndexLegContext,
    stats: IndexStats,
    startTime: number,
    progressCallback: ProgressCallback | undefined,
  ): Promise<IndexStats> {
    const { files, absolutePath, aliasCollectionName, setup, synchronizer, ctx, quarantineStore, skippedFileStore } =
      leg;
    const heartbeat = new HeartbeatGuard({
      start: () => {
        this.startHeartbeat(setup.targetCollection);
        return () => {
          this.stopHeartbeat();
        };
      },
    });

    return heartbeat.run(async () => {
      // Pause HNSW indexing while we bulk-ingest. Reactive HNSW build during
      // upserts otherwise throttles ingest; deferring to a single post-ingest
      // pass is 2-3× faster on large codebases. A resume also deletes the
      // paths it is about to rewrite, under the same pause.
      return new OptimizerLifecycle(this.qdrant).with(setup.targetCollection, async () => {
        const session = await this.beginFirstIndexResume(leg, progressCallback);
        if (session) {
          ctx.chunkPipeline.addOnChunksStored((items) => {
            session.gate.onChunksStored(
              items.map((item) => repoRelativePath(item.codebasePath, item.chunk.metadata.filePath)),
            );
          });
        }
        const result = await this.processAndTrack(
          session?.files ?? files,
          absolutePath,
          ctx,
          { quarantineStore, skippedFileStore },
          progressCallback,
          session?.gate,
        );
        stats.filesIndexed = result.filesProcessed;
        stats.chunksCreated = result.chunksCreated;
        if (result.errors.length > 0) {
          stats.errors?.push(...result.errors);
        }

        progressCallback?.({
          phase: "storing",
          current: result.chunksCreated,
          total: result.chunksCreated,
          percentage: 90,
          message: "Finalizing embeddings and storage...",
        });

        const enrichmentResult = await this.completePipeline(
          ctx,
          result.chunkMap,
          {
            targetCollection: setup.targetCollection,
            collectionAlias: aliasCollectionName,
            absolutePath,
            modelInfo: leg.modelInfo,
            ...(leg.routedEntry ? { routedEntry: leg.routedEntry } : {}),
            promote: async () => this.finalizeAlias(aliasCollectionName, setup),
            persist: async () => {
              const saved = await this.saveSnapshot(synchronizer, files, stats, skippedFileStore, {
                aliasVersion: setup.aliasVersion,
                declaredTestFiles: leg.declaredTestFiles,
              });
              if (saved) await session?.store.discard();
            },
          },
          async () => {
            this.logPipelineCompletion(ctx);
            this.reportFinalEmbeddingProgress(ctx, result.chunksQueued, progressCallback);
            await session?.gate.settled();
          },
        );
        stats.enrichmentStatus = enrichmentResult.status;
        stats.enrichmentMetrics = enrichmentResult.metrics;
        stats.durationMs = Date.now() - startTime;
        return stats;
      });
    });
  }

  // ── Scanning ───────────────────────────────────────────

  private async scanAndReport(
    absolutePath: string,
    options?: IndexOptions,
    progressCallback?: ProgressCallback,
  ): Promise<{ scanned: ScannedRunFiles; scanner: FileScanner }> {
    progressCallback?.({
      phase: "scanning",
      current: 0,
      total: 100,
      percentage: 0,
      message: "Scanning files...",
    });

    const scanner = this.createScanner({
      extensions: options?.extensions,
      customIgnorePatterns: options?.ignorePatterns,
    });
    const scanned = await this.scanFiles(absolutePath, scanner, options?.collectionRun);
    return { scanned, scanner };
  }

  // ── Collection setup ───────────────────────────────────

  /**
   * The width to build the collection at, in descending order of authority:
   * the provider's own model-info answer, then a measured probe embedding, then
   * the configured value.
   *
   * The probe exists for providers with no model-info API — Cohere and Voyage
   * never expose one and send no dimension parameter, so without it their width
   * comes from a static table that is silently wrong for any unlisted model, and
   * the collection itself ends up the wrong size. One short embedding settles
   * what no API will tell us. Costs a single request, and only when a collection
   * is actually being created.
   */
  private async resolveVectorSize(dimensionsOverride?: number): Promise<number> {
    if (dimensionsOverride !== undefined && dimensionsOverride > 0) return dimensionsOverride;
    try {
      const probe = await this.embeddings.embed("tea-rags vector width probe");
      if (probe.embedding.length > 0) return probe.embedding.length;
    } catch (error) {
      // A failed probe is not fatal: the configured width remains the best
      // answer available, and a real width conflict now surfaces as a typed
      // error at the first upsert rather than as an opaque Qdrant rejection.
      if (isDebug()) console.error("[Index] Vector-width probe failed, using configured dimensions:", error);
    }
    return this.embeddings.getDimensions();
  }

  private async setupCollection(
    aliasCollectionName: CollectionAlias,
    absolutePath: string,
    options?: IndexOptions,
    dimensionsOverride?: number,
  ): Promise<SetupResult> {
    const exists = await this.qdrant.collectionExists(aliasCollectionName);

    /* v8 ignore next 8 -- defensive guard: facade handles exists-without-force via reindexChanges */
    if (exists && !options?.forceReindex) {
      return {
        ready: false,
        // Never addressed — a not-ready setup indexes nothing.
        targetCollection: resolvePhysicalCollection(aliasCollectionName, []),
        aliasVersion: 0,
        isFirstIndex: false,
        isMigration: false,
      };
    }

    // Unfinished first index: the alias was never published, so keep writing
    // the physical collection that already holds the points. --force falls
    // through and allocates a new version. A live generation is refused; two
    // checkpoints are not guessed at. Returning here is before orphan cleanup,
    // so older generations stay, and the in-progress marker is left as it is.
    if (!exists && options?.forceReindex !== true) {
      const adopted = await this.adoptUnfinishedFirstIndex(aliasCollectionName, absolutePath);
      if (adopted) return adopted;
    }

    // Derive version from Qdrant truth (NOT from the snapshot, which can lag or
    // be lost and hand back a colliding version). The snapshot is still
    // loaded/written elsewhere for sync purposes — it is just no longer the
    // version source. See version-resolver.ts.
    const isAlias = exists ? await this.qdrant.aliases.isAlias(aliasCollectionName) : false;
    const aliasTargetPhysicalCollectionName = isAlias
      ? findAliasTarget(aliasCollectionName, await this.qdrant.aliases.listAliases())
      : undefined;
    const allPhysicalCollectionNames = await this.qdrant.listCollections();

    // Detect migration: real collection exists but is not an alias
    const isMigration = exists && !isAlias;

    // Compute new version from the live alias target + any leftover versioned
    // collections (orphans), so a new version never re-collides with state Qdrant
    // already holds.
    const computedVersion = computeNewVersion({
      collectionName: aliasCollectionName,
      aliasTargetCollection: aliasTargetPhysicalCollectionName,
      allCollections: allPhysicalCollectionNames,
      isMigration,
    });
    // The collection to switch the alias away from is exactly what the alias
    // currently points to (undefined on first index / migration).
    const previousPhysicalCollectionName = aliasTargetPhysicalCollectionName;

    // Orphan cleanup before creating new version — also drops the per-version
    // codegraph DuckDB file for each deleted orphan (best-effort, non-fatal).
    await cleanupOrphanedVersions(this.qdrant, aliasCollectionName, this.codegraphRemover);

    // Ancient-orphan sweep: reclaim `<base>_v<N>.duckdb` files whose Qdrant
    // collection is already gone (invisible to cleanupOrphanedVersions, which
    // only iterates live Qdrant collections). Skips the active alias target and
    // any DB still backed by a live Qdrant collection. Best-effort, non-fatal.
    if (this.codegraphLister && this.codegraphRemover) {
      await sweepCodegraphOrphans(this.qdrant, aliasCollectionName, this.codegraphLister, this.codegraphRemover);
    }

    // Take the version. `computedVersion` is only a starting point: it comes
    // from a snapshot of Qdrant taken moments ago, and a concurrent force run
    // that read the same snapshot computes the same number. The claim skips a
    // version a live run holds (never deleting it — that is what killed the
    // owning run before) and reclaims one nothing holds, so a crash leftover is
    // still reused rather than hoarded. See infra/collection-build-lease.ts.
    const vectorSize = await this.resolveVectorSize(dimensionsOverride);
    const claim = await claimVersionedCollection({
      qdrant: this.qdrant,
      baseCollectionName: aliasCollectionName,
      firstVersion: computedVersion,
      createLeasedCollection: async (physicalCollectionName) => {
        await this.qdrant.createCollection(
          physicalCollectionName,
          vectorSize,
          "Cosine",
          this.config.enableHybridSearch,
          this.config.quantizationScalar,
          this.config.turboQuant,
        );
        // Publish the lease immediately: until this marker lands, no other run
        // can tell this collection apart from an abandoned one. Schema init
        // waits — it is a dozen round trips of blind window otherwise.
        await storeIndexingMarker(
          this.qdrant,
          this.embeddings,
          physicalCollectionName,
          false,
          undefined,
          this.teaRagsVersion,
        );
      },
    });
    const targetPhysicalCollectionName = claim.collectionName;

    if (isDebug()) {
      console.error(
        `[Index] Setup: version=${claim.version} (computed ${computedVersion}), target=${targetPhysicalCollectionName}, ` +
          `previous=${previousPhysicalCollectionName ?? "none"}, migration=${isMigration}`,
      );
    }

    const schemaManager = this.deps.createSchemaManager(targetPhysicalCollectionName);
    await schemaManager.initializeSchema(targetPhysicalCollectionName);

    return {
      ready: true,
      targetCollection: targetPhysicalCollectionName,
      previousCollection: previousPhysicalCollectionName,
      aliasVersion: claim.version,
      // First index: nothing exists yet (no alias, no real collection).
      isFirstIndex: !exists && !isMigration,
      isMigration,
    };
  }

  /**
   * Continue the unfinished physical collection when the alias does not exist.
   * Does not delete it and does not republish `indexingComplete: false` — that
   * would recreate the marker the crashed run already wrote. Heartbeat starts
   * later, in `executeIndexLeg`.
   */
  private async adoptUnfinishedFirstIndex(
    aliasCollectionName: CollectionAlias,
    absolutePath: string,
  ): Promise<SetupResult | undefined> {
    const startedAt = Date.now();
    const generations = await loadFirstIndexGenerations(this.qdrant, this.snapshotDir, aliasCollectionName);
    if (hasLiveFirstIndexGeneration(generations, startedAt)) {
      throw new IndexingAlreadyInProgressError(absolutePath);
    }
    const selected = selectFirstIndexResume(generations, startedAt);
    if (!selected) return undefined;
    return {
      ready: true,
      targetCollection: selected.physical,
      aliasVersion: selected.version,
      isFirstIndex: true,
      isMigration: false,
      resumed: true,
    };
  }

  /**
   * First-index checkpoint for this run. A fresh collection records files as
   * they finish so the next crash can resume. A resumed collection loads the
   * checkpoint, or scrolls `relativePathExact` once when that checkpoint is
   * missing, then ingests only what the plan still owes.
   */
  private async beginFirstIndexResume(
    leg: IndexLegContext,
    progressCallback: ProgressCallback | undefined,
  ): Promise<{ store: FirstIndexResumeStore; gate: FileStoreGate; files: string[] } | undefined> {
    const { setup, files, absolutePath, synchronizer, aliasCollectionName } = leg;
    if (!setup.isFirstIndex) return undefined;

    const store = new FirstIndexResumeStore(this.snapshotDir, aliasCollectionName, setup.targetCollection);
    const metadata = synchronizer.getCachedFileMetadata();
    if (!setup.resumed) {
      return { store, gate: new FileStoreGate(store, metadata), files };
    }

    const loaded = await store.load();
    let done = loaded;
    let storedPaths: ReadonlySet<string> | undefined;
    if (done === null) {
      const stored = await this.qdrant.scrollFieldValues(setup.targetCollection, RELATIVE_PATH_EXACT_KEY);
      const derived = checkpointFromStoredPaths(stored, metadata);
      if (derived.missingFromDisk.length > 0) {
        await this.qdrant.deletePointsByPaths(setup.targetCollection, derived.missingFromDisk);
      }
      ({ done } = derived);
      storedPaths = new Set(stored);
      await store.save(done);
    }

    const diskPaths = files.map((file) => repoRelativePath(absolutePath, file));
    const plan = planResumeFiles({ diskPaths, done, current: metadata, storedPaths });
    if (plan.pathsToDelete.length > 0) {
      await this.qdrant.deletePointsByPaths(setup.targetCollection, plan.pathsToDelete);
    }
    const kept = plan.unchanged.length;
    const left = plan.rewrite.length + plan.ingest.length;
    progressCallback?.({
      phase: "scanning",
      current: kept,
      total: diskPaths.length,
      percentage: diskPaths.length === 0 ? 100 : Math.round((kept / diskPaths.length) * 100),
      message: `Resume ${setup.targetCollection}: ${kept} files kept, ${left} left`,
    });
    const reingest = new Set([...plan.rewrite, ...plan.ingest]);
    return {
      store,
      gate: new FileStoreGate(store, metadata),
      files: files.filter((file) => reingest.has(repoRelativePath(absolutePath, file))),
    };
  }

  // ── Alias finalization ─────────────────────────────────

  private async finalizeAlias(collectionName: string, setup: SetupResult): Promise<void> {
    if (setup.isFirstIndex) {
      // First time: create alias pointing to _v1
      await this.qdrant.aliases.createAlias(collectionName, setup.targetCollection);
    } else if (setup.isMigration) {
      // Migration: delete real collection, create alias to new versioned one
      // Brief ~100ms downtime (one-time migration cost)
      await this.qdrant.deleteCollection(collectionName);
      await this.qdrant.aliases.createAlias(collectionName, setup.targetCollection);
      // Drop the migrated-away collection's codegraph DB (best-effort). Until the
      // alias above replaced it, the name was a real, unversioned collection.
      await this.removeCodegraphDb(resolvePhysicalCollection(collectionName, []));
    } else if (setup.previousCollection) {
      // Atomic switch — zero downtime
      await this.qdrant.aliases.switchAlias(collectionName, setup.previousCollection, setup.targetCollection);
      await this.qdrant.deleteCollection(setup.previousCollection);
      // Drop the superseded version's per-version codegraph DB (best-effort) —
      // otherwise it leaks alongside every reindex (the deleted Qdrant
      // collection's DuckDB file is never reclaimed by orphan cleanup, which
      // only sees the NEXT reindex's orphans).
      await this.removeCodegraphDb(setup.previousCollection);
    }
  }

  /**
   * Remove a deleted collection's per-version codegraph DuckDB file. Best-effort
   * and non-fatal — a missing file is a no-op and any remover failure is
   * swallowed (logged in debug) so codegraph cleanup never aborts finalization.
   * No-op when codegraph is disabled (no remover wired).
   */
  private async removeCodegraphDb(physicalCollectionName: PhysicalCollectionName): Promise<void> {
    if (!this.codegraphRemover) return;
    await this.codegraphRemover(physicalCollectionName).catch((err) => {
      if (isDebug()) {
        console.error(`[Index] codegraph DB cleanup failed for ${physicalCollectionName} (non-fatal):`, err);
      }
    });
  }

  // ── File processing ────────────────────────────────────

  /**
   * yl9tv Task 5b — the full-index pipeline drives the codegraph cross-pass when
   * a provider accepts extractions (codegraph on). This single gate feeds BOTH
   * the worker `crossPass` flag (via `beginRun`) AND the `onFileExtraction`
   * wiring below, so they never diverge. `reindex_changes` (`ReindexPipeline`)
   * inherits the base `false` and keeps the worker's extractOneFile path.
   */
  protected override crossPassExtractionEnabled(): boolean {
    return this.enrichment.acceptsExtractions();
  }

  /**
   * A full index scans and resolves every file of the project, so its run
   * covers the whole corpus of every language it walks (bd tea-rags-mcp-xpmwg).
   * A `--languages`-restricted `--force` still qualifies: the rebuilt
   * collection and its codegraph database hold only those languages. It is also
   * the one pipeline whose run takes the codegraph cross-pass.
   */
  protected override enrichmentRunSpec(input: StreamedEnrichmentRunInput): EnrichmentRunSpec {
    return fullIndexRunSpec({ ...input, crossPass: this.crossPassExtractionEnabled() });
  }

  private async processAndTrack(
    files: string[],
    absolutePath: string,
    ctx: ProcessingContext,
    stores: { quarantineStore: QuarantineStore; skippedFileStore: SkippedFileStore },
    progressCallback?: ProgressCallback,
    resumeGate?: FileStoreGate,
  ) {
    const { quarantineStore, skippedFileStore } = stores;
    let filesProcessed = 0;
    let chunksQueued = 0;

    // The embedding bar is determinate from the first embedding job (numbers
    // present); the CLI renderer shows glyphs only before that, during
    // scanning/chunking. So embedding updates are always totalFinal: true.
    ctx.chunkPipeline.setOnProgress((itemsProcessed, throughput) => {
      progressCallback?.({
        phase: "embedding",
        current: itemsProcessed,
        total: chunksQueued,
        percentage: chunksQueued > 0 ? Math.round((itemsProcessed / chunksQueued) * 100) : 0,
        message: `Embedding: ${itemsProcessed}/${chunksQueued} chunks`,
        throughput,
        totalFinal: true,
      });
    });

    const result = await processFiles(
      files,
      absolutePath,
      ctx.chunkerPool,
      ctx.chunkPipeline,
      {
        enableGitMetadata: this.config.enableGitMetadata === true,
        maxChunksPerFile: this.config.maxChunksPerFile,
        maxTotalChunks: this.config.maxTotalChunks,
        concurrency: this.tuning.fileConcurrency,
        quarantineStore,
        skippedFileStore,
        // yl9tv Task 5b cross-pass tee: on the full-index path, forward each
        // file's codegraph FileExtraction (from the chunker's single parse) to
        // the coordinator → MAIN-thread provider's acceptExtraction, which
        // sync-appends it to the deterministic input spill the off-thread worker
        // drains in finalize (no main-thread sink → no leak; worker no-ops its
        // re-parse → no jitter). Gated on crossPassExtractionEnabled() (the SAME
        // gate as the worker crossPass flag, so wiring + flag agree). Presence of
        // this hook flips the chunker worker's emitExtraction on.
        onFileExtraction: this.crossPassExtractionEnabled()
          ? (extraction) => {
              this.enrichment.onFileExtraction(ctx.enrichmentRun, extraction);
            }
          : undefined,
      },
      {
        onFileProcessed: (filePath, chunksCount) => {
          resumeGate?.onFileSubmitted(repoRelativePath(absolutePath, filePath), chunksCount);
          filesProcessed++;
          chunksQueued += chunksCount;
          // Push the growing chunk total so git chunk enrichment divides by the
          // SAME denominator embeddings uses (chunksQueued), not its own lagging
          // stored count — that is what produced the misleading 98% bar.
          this.enrichment.setChunkTotal(ctx.enrichmentRun, chunksQueued);
          // Make the embeddings bar determinate from the moment a chunk queue
          // exists (chunksQueued > 0): real embedded count over the queue size.
          // The bar appears at the first chunked file instead of waiting for the
          // first completed embed batch (which can be many seconds in). `current`
          // is the actual embedded count (itemsProcessed), never the file count,
          // so the percentage still reflects embedding — not chunking — progress.
          const embedded = ctx.chunkPipeline.getStats().itemsProcessed;
          progressCallback?.({
            phase: "embedding",
            current: embedded,
            total: chunksQueued,
            percentage: chunksQueued > 0 ? Math.round((embedded / chunksQueued) * 100) : 0,
            message: `Embedding: ${embedded}/${chunksQueued} chunks`,
            totalFinal: true,
          });
          if (filesProcessed === 1 || filesProcessed % 10 === 0) {
            progressCallback?.({
              phase: "chunking",
              current: filesProcessed,
              total: files.length,
              percentage: Math.round((filesProcessed / files.length) * 100),
              message: `Chunking: ${filesProcessed}/${files.length} files`,
            });
          }
        },
      },
    );
    // Reliable final push: chunking is done, chunksQueued is final regardless of
    // any files skipped before onFileProcessed could fire for them.
    this.enrichment.setChunkTotal(ctx.enrichmentRun, chunksQueued);
    return { ...result, chunksQueued };
  }

  // ── Finalization helpers ───────────────────────────────

  private logPipelineCompletion(ctx: ProcessingContext): void {
    if (isDebug()) {
      const finalPipelineStats = ctx.chunkPipeline.getStats();
      console.error(
        `[Index] Pipeline completed: ${finalPipelineStats.itemsProcessed} chunks in ${finalPipelineStats.batchesProcessed} batches, ` +
          `${finalPipelineStats.throughput.toFixed(1)} chunks/s`,
      );
    }
  }

  /**
   * Final embedding push once the pipeline has drained: current === total.
   * Uses chunksQueued as denominator — same as in-loop updates — so the
   * progress bar total never jumps. Under quarantine chunksQueued may exceed
   * itemsProcessed, making percentage < 100 (truthful).
   */
  private reportFinalEmbeddingProgress(
    ctx: ProcessingContext,
    chunksQueued: number,
    progressCallback?: ProgressCallback,
  ): void {
    const finalPipelineStats = ctx.chunkPipeline.getStats();
    progressCallback?.({
      phase: "embedding",
      current: finalPipelineStats.itemsProcessed,
      total: chunksQueued,
      percentage: chunksQueued > 0 ? Math.round((finalPipelineStats.itemsProcessed / chunksQueued) * 100) : 100,
      message: `Embedding: ${finalPipelineStats.itemsProcessed}/${chunksQueued} chunks`,
      throughput: finalPipelineStats.throughput,
      // Chunking has completed by now → chunksQueued is the final denominator.
      totalFinal: true,
    });
  }

  /**
   * Takes the run's synchronizer rather than building its own: that instance is
   * holding the hashes computed before the pipeline started, so the snapshot is
   * written from them instead of re-reading and re-hashing the whole corpus
   * (bd tea-rags-mcp-o317j).
   *
   * A runtime-skipped path (`SkippedFileStore#retryablePaths`) is retained as
   * the previous snapshot had it — and this synchronizer loaded none, so it is
   * left OUT. The next incremental pass then reports it as added and re-ingests
   * it; stamping it from the disk scan made the hole permanent (bd
   * tea-rags-mcp-muj77).
   */
  private async saveSnapshot(
    synchronizer: ParallelFileSynchronizer,
    files: string[],
    stats: IndexStats,
    skippedFileStore: SkippedFileStore,
    { aliasVersion, declaredTestFiles }: { aliasVersion?: number; declaredTestFiles: readonly string[] },
  ): Promise<boolean> {
    try {
      const runtimeSkipped = await skippedFileStore.retryablePaths();
      if (runtimeSkipped.size > 0) stats.runtimeSkippedFiles = runtimeSkipped.size;
      await synchronizer.updateSnapshot(files, undefined, {
        ...(aliasVersion ? { aliasVersion } : {}),
        declaredTestFiles,
        ...(runtimeSkipped.size > 0 ? { retainPrevious: runtimeSkipped } : {}),
      });
      return true;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error("Failed to save snapshot:", errorMessage);
      stats.errors?.push(`Snapshot save failed: ${errorMessage}`);
      return false;
    }
  }
}
