/**
 * ReindexPipeline - Incremental re-indexing of changed files.
 *
 * Orchestrates: scan → detect changes → classify ignore changes →
 * delete old → process new/modified → snapshot.
 * File processing logic is delegated to FileProcessor.
 */

import type { PhysicalCollectionName } from "../../../contracts/types/collection-identity.js";
import type {
  IndexCollectionRun,
  SubCollectionDocReferenceRefreshOutcome,
} from "../../../contracts/types/collection-run.js";
import type { RechunkFileSelector } from "../../../contracts/types/rechunk.js";
import { isDebug } from "../../../primitives/diagnostics/index.js";
import type { ChangeStats, ChunkLookupEntry, FileChanges, ProgressCallback } from "../../../types.js";
import { NotIndexedError, PartialDeletionError, ReindexFailedError, SnapshotMissingError } from "../errors/index.js";
import { cleanupOrphanedVersions, sweepCodegraphOrphans } from "../infra/alias-cleanup.js";
import {
  BaseIndexingPipeline,
  type IndexingRunSealSpec,
  type PipelineRegistryDeps,
  type PipelineTuning,
  type ProcessingContext,
} from "../pipeline/base.js";
import type {
  RecomputeProviderDeferral,
  RepairPassRecomputeDeferral,
} from "../pipeline/enrichment/recompute-deferral.js";
import type { DeferredChunkRecoveryHandoff } from "../pipeline/enrichment/recovery.js";
import { pipelineLog } from "../pipeline/infra/debug-log/index.js";
import { rebuildMigrationCorpus } from "../pipeline/migration-corpus.js";
import { migrationCollectionName } from "../pipeline/migration-files.js";
import type { FileScanner } from "../pipeline/scanner.js";
import type { DeletionOutcome } from "../sync/deletion/outcome.js";
import { performDeletion, type DeletionConfig } from "../sync/deletion/strategy.js";
import {
  countIndexHoles,
  QuarantineStore,
  readPointFileCount,
  selectIndexHolePaths,
  SkippedFileStore,
  type ParallelFileSynchronizer,
} from "../sync/index.js";
import { SnapshotCleaner } from "../sync/snapshot/snapshot-cleaner.js";
import { selectRechunkWorkSet } from "./rechunk-work-set.js";
import { executeReindexPipelines } from "./reindex-parallel-executor.js";
import { resolvePhysicalCollection } from "./version-resolver.js";

interface ReindexContext {
  absolutePath: string;
  /**
   * Stable Qdrant alias. Addresses artifacts that must survive a version bump:
   * the quarantine store and the project registry entry.
   */
  collectionName: string;
  /**
   * Physical, versioned collection the alias points at (equal to
   * `collectionName` when there is no alias). Addresses everything opened by
   * LITERAL name — above all the codegraph DuckDB file, which
   * `GraphDbClientPool.pathFor()` derives from the string it is handed.
   * Qdrant resolves either name server-side, so passing the alias here looked
   * harmless while it silently wrote a shadow `<alias>.duckdb` no reader opens
   * (bd tea-rags-mcp-6goqa). Mirrors `SetupResult.targetCollection` on the
   * force path.
   */
  targetCollection: PhysicalCollectionName;
  synchronizer: ParallelFileSynchronizer;
  scanner: FileScanner;
  /** The run's files — after routing on a routed run. */
  currentFiles: string[];
  /** The collection of a project run this run indexes (bd tea-rags-mcp-fl2q.2); absent on an unrouted run. */
  collectionRun?: IndexCollectionRun;
  /**
   * The files this run classifies as test code by a cross-file declaration
   * (bd tea-rags-mcp-52wk3.10), already installed into classification; the
   * seal persists them with the snapshot for the next run's flip check.
   */
  declaredTestFiles: readonly string[];
  /**
   * The providers this run enriches and completes, set once the deferral is
   * settled (`ReindexPipeline#settleRecomputeDeferral`). Undefined — every
   * provider — unless a `--force-enrichments` sync leg left some to the
   * recompute that follows it (bd tea-rags-mcp-b4drg).
   */
  runProviderKeys?: readonly string[];
  /**
   * This run is a `--force-enrichments` sync leg: the operation refreshes the
   * statistics after its recompute, so the run fires no stats callback (bd
   * tea-rags-mcp-pb435). Follows the deferral's presence, not which providers it
   * kept — a leg whose providers all declined is refreshed after just the same.
   */
  statsRefreshDeferred?: boolean;
}

export class ReindexPipeline extends BaseIndexingPipeline {
  constructor(
    qdrant: ConstructorParameters<typeof BaseIndexingPipeline>[0],
    embeddings: ConstructorParameters<typeof BaseIndexingPipeline>[1],
    config: ConstructorParameters<typeof BaseIndexingPipeline>[2],
    enrichment: ConstructorParameters<typeof BaseIndexingPipeline>[3],
    deps: ConstructorParameters<typeof BaseIndexingPipeline>[4],
    private readonly deleteConfig: DeletionConfig = { batchSize: 500, concurrency: 8 },
    tuning?: PipelineTuning,
    registryDeps?: PipelineRegistryDeps,
  ) {
    super(qdrant, embeddings, config, enrichment, deps, tuning, registryDeps);
  }

  async reindexChanges(
    path: string,
    progressCallback?: ProgressCallback,
    overrides?: {
      chunkSize?: number;
      modelInfo?: { model: string; contextLength: number; dimensions: number };
      /**
       * Chunks pre-reindex recovery handed to this run instead of healing them
       * (bd tea-rags-mcp-fxio5). Their files join the repair walk and their
       * entries seed the run's deferred chunk map, so they settle with this
       * run's deferred-pass semantics rather than a pre-walk approximation.
       */
      deferredChunkHandoff?: DeferredChunkRecoveryHandoff;
      /**
       * Scoped force (bd tea-rags-mcp-j4oww): every indexed file this selector
       * picks joins the work set as a MODIFIED file and is re-chunked in place.
       */
      rechunk?: RechunkFileSelector;
      /**
       * Set ONLY by the sync leg of `--force-enrichments`
       * (`IndexingOps#recomputeEnrichments`): the providers the recompute that
       * follows will rebuild, which this run leaves to it (bd
       * tea-rags-mcp-b4drg) — see `settleRecomputeDeferral`. MCP
       * `index_codebase` and the auto-updater never pass it.
       */
      recomputeDeferral?: RecomputeProviderDeferral;
      /** One collection of a project run (bd tea-rags-mcp-fl2q.2): its target and route. */
      collectionRun?: IndexCollectionRun;
    },
  ): Promise<ChangeStats> {
    const startTime = Date.now();
    const collectionRun = overrides?.collectionRun;
    const { absolutePath, collectionName: aliasCollectionName } = await this.resolveContext(path, collectionRun);
    // A routed call sets its project's docs sub-collection files for every completion
    // it causes; a child's run, which carries none, clears them (bd tea-rags-mcp-u7z8h).
    if (collectionRun) this.enrichment.setSubCollectionDocFiles(absolutePath, collectionRun.subCollectionDocFiles);
    await this.sweepOrphanedVersions(aliasCollectionName);
    const stats = this.initChangeStats();

    try {
      const ctx = await this.prepareReindexContext(absolutePath, aliasCollectionName, collectionRun);
      if (collectionRun) stats.filesRouted = ctx.currentFiles.length;
      const holesRepaired = await this.repairIndexHoles(ctx);
      if (holesRepaired > 0) stats.filesHolesRepaired = holesRepaired;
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
          scanner: ctx.scanner,
          synchronizer: this.deps.createSynchronizer(absolutePath, migrationCollectionName(aliasCollectionName)),
        });
      }
      await this.invalidateDeclaredTestFileFlips(ctx);
      if (overrides?.rechunk) {
        stats.filesRechunked = await this.invalidateRechunkWorkSet(ctx, overrides.rechunk);
      }
      const { changes, retryPaths, quarantineStore, skippedFileStore } = await this.detectChangesAndRetries(
        ctx,
        stats,
        progressCallback,
      );
      const recomputeDeferral = overrides?.recomputeDeferral;
      if (recomputeDeferral) ctx.statsRefreshDeferred = true;
      const deferredProviderKeys = recomputeDeferral
        ? this.enrichment.resolveRecomputeDeferredProviderKeys(recomputeDeferral, [
            ...changes.added,
            ...changes.modified,
            ...retryPaths,
          ])
        : new Set<string>();
      const { repaired, deferredChunkHandoff } = await this.repairProviderStores(
        ctx,
        overrides?.deferredChunkHandoff,
        changes,
        retryPaths,
        recomputeDeferral && deferredProviderKeys.size > 0
          ? {
              providerKeys: deferredProviderKeys,
              languages: recomputeDeferral.languages,
              handedOverRelPaths: recomputeDeferral.handedOverRelPaths,
              onDeclined: (providerKey) => deferredProviderKeys.delete(providerKey),
            }
          : undefined,
      );
      this.settleRecomputeDeferral(ctx, deferredProviderKeys);

      if (this.hasNoChanges(stats) && retryPaths.length === 0) {
        return await this.finalizeNoChangesRun(ctx, stats, startTime, repaired, deferredChunkHandoff);
      }

      // Deletion-only: no files to add/modify/retry → skip pipeline init and enrichment
      if (changes.added.length === 0 && changes.modified.length === 0 && retryPaths.length === 0) {
        return await this.finalizeDeletionOnlyRun(
          ctx,
          changes,
          stats,
          startTime,
          progressCallback,
          repaired,
          deferredChunkHandoff,
        );
      }

      return await this.executeChangesLeg(
        ctx,
        changes,
        retryPaths,
        { quarantineStore, skippedFileStore },
        deferredChunkHandoff,
        stats,
        startTime,
        progressCallback,
        overrides?.chunkSize,
      );
    } catch (error) {
      this.wrapUnexpectedError(error, ReindexFailedError);
    } finally {
      this.stopHeartbeat();
      const cleaner = new SnapshotCleaner(this.snapshotDir, aliasCollectionName);
      await cleaner.cleanupAfterIndexing();
    }
  }

  // ── Orphan sweep ─────────────────────────────────────────

  /**
   * Best-effort pre-run cleanup of artifacts no live collection claims.
   * A sweep failure must never abort an incremental reindex — the sweep is
   * logged and swallowed.
   */
  private async sweepOrphanedVersions(aliasCollectionName: string): Promise<void> {
    // Orphan sweep (55xk2): versioned targets left by killed runs
    // (`<base>_vN` no alias points at) used to survive every INCREMENTAL
    // reindex — only the force path cleaned them at setup, so they piled up
    // between force runs. Same cleanup here, best-effort: a sweep failure
    // must never abort an incremental reindex.
    try {
      await cleanupOrphanedVersions(this.qdrant, aliasCollectionName, this.codegraphRemover);
      if (this.codegraphLister && this.codegraphRemover) {
        await sweepCodegraphOrphans(this.qdrant, aliasCollectionName, this.codegraphLister, this.codegraphRemover);
      }
    } catch (err) {
      if (isDebug()) {
        console.error(`[Reindex] orphan sweep failed (non-fatal):`, err);
      }
    }
  }

  /**
   * The parent's doc-reference pass for a run that indexed only its docs
   * sub-collections (bd tea-rags-mcp-j4osh). A docs child runs without
   * codegraph, so the parent's hook covers its markdown — and only main's run
   * reached that hook. This asks the same collection completion over main's
   * STORED snapshot hashes (main is neither scanned nor embedded, and nothing
   * is written to its Qdrant collection) plus the docs-child files.
   *
   * The snapshot is marked complete: it lists every file main indexed, under
   * the route main's own run scans with — the claim a routed run of main makes
   * of its scan — so a docs-child file gone from disk, in neither list, loses
   * its reference rows. A main file changed since keeps its stamped hash and
   * waits for main's own run.
   */
  async refreshSubCollectionDocReferences(
    path: string,
    collectionRun: IndexCollectionRun,
  ): Promise<SubCollectionDocReferenceRefreshOutcome> {
    const { absolutePath, collectionName: aliasCollectionName } = await this.resolveContext(path, collectionRun);
    if (!(await this.qdrant.collectionExists(aliasCollectionName))) {
      return { status: "skipped", reason: "notIndexed" };
    }
    const synchronizer = this.deps.createSynchronizer(absolutePath, aliasCollectionName);
    if (!(await synchronizer.initialize())) return { status: "skipped", reason: "noSnapshot" };
    const targetPhysicalCollectionName = resolvePhysicalCollection(
      aliasCollectionName,
      await this.qdrant.aliases.listAliases(),
    );
    await this.enrichment.runStoredCollectionCompletion(absolutePath, targetPhysicalCollectionName, {
      fileContentHashes: synchronizer.getSnapshotFileHashes(),
      fileContentHashesComplete: true,
      subCollectionDocFiles: collectionRun.subCollectionDocFiles ?? [],
    });
    return { status: "refreshed" };
  }

  // ── Preparation ──────────────────────────────────────────

  private async prepareReindexContext(
    absolutePath: string,
    collectionName: string,
    collectionRun?: IndexCollectionRun,
  ): Promise<ReindexContext> {
    const exists = await this.qdrant.collectionExists(collectionName);
    if (!exists) {
      throw new NotIndexedError(absolutePath);
    }

    // "qdrant-setup" stage (csyve) — the reindex path's pre-ingest Qdrant work
    // is the snapshot/schema/sparse migration sweep (no fresh collection create).
    const qdrantSetupStart = Date.now();
    await this.runMigrations(collectionName, absolutePath);
    pipelineLog.addStageTime("qdrant-setup", Date.now() - qdrantSetupStart);

    const synchronizer = this.deps.createSynchronizer(absolutePath, collectionName);
    const hasSnapshot = await synchronizer.initialize();
    if (!hasSnapshot) {
      throw new SnapshotMissingError(absolutePath);
    }

    const scanner = this.createScanner();
    const scanned = await this.scanFiles(absolutePath, scanner, collectionRun);
    const currentFiles = scanned.files;
    const declaredTestFiles = await this.installRunDeclaredTestFiles(absolutePath, scanned);

    const targetPhysicalCollectionName = resolvePhysicalCollection(
      collectionName,
      await this.qdrant.aliases.listAliases(),
    );

    return {
      absolutePath,
      collectionName,
      targetCollection: targetPhysicalCollectionName,
      synchronizer,
      scanner,
      currentFiles,
      ...(collectionRun ? { collectionRun } : {}),
      declaredTestFiles,
    };
  }

  private async runMigrations(collectionName: string, absolutePath: string): Promise<void> {
    const migrator = this.deps.createMigrator(collectionName, absolutePath);

    const snapshotResult = await migrator.run("snapshot");
    if (snapshotResult.steps.length > 0) {
      pipelineLog.reindexPhase("snapshot_migration", {
        fromVersion: snapshotResult.fromVersion,
        toVersion: snapshotResult.toVersion,
        steps: snapshotResult.steps.map((s) => s.applied?.join(", ") ?? s.name),
      });
    }

    const schemaResult = await migrator.run("schema");
    if (schemaResult.steps.length > 0) {
      pipelineLog.reindexPhase("schema_migration", {
        fromVersion: schemaResult.fromVersion,
        toVersion: schemaResult.toVersion,
        steps: schemaResult.steps.map((s) => s.applied?.join(", ") ?? s.name),
      });
    }

    const sparseResult = await migrator.run("sparse");
    if (sparseResult.steps.length > 0) {
      pipelineLog.reindexPhase("sparse_migration", {
        fromVersion: sparseResult.fromVersion,
        toVersion: sparseResult.toVersion,
        steps: sparseResult.steps.map((s) => s.applied?.join(", ") ?? s.name),
      });
    }

    // Stats backfills read the collection that is already stored — no
    // re-embedding — so they belong on this sweep rather than behind a
    // reindex prompt. It runs before the change detection early-returns,
    // which is what lets a quiet repository still pick up a backfill.
    const statsResult = await migrator.run("stats");
    if (statsResult.steps.length > 0) {
      pipelineLog.reindexPhase("stats_migration", {
        fromVersion: statsResult.fromVersion,
        toVersion: statsResult.toVersion,
        steps: statsResult.steps.map((s) => s.applied?.join(", ") ?? s.name),
      });
    }

    // After the schema pipeline, so its own indexes already exist: creates the
    // declared payload indexes an existing collection lacks and names the
    // undeclared ones (bd tea-rags-mcp-mimq0). A clean collection costs one read.
    const payloadIndexResult = await migrator.run("payloadIndexes");
    if (payloadIndexResult.steps.length > 0) {
      pipelineLog.reindexPhase("payload_index_reconcile", {
        fromVersion: payloadIndexResult.fromVersion,
        toVersion: payloadIndexResult.toVersion,
        steps: payloadIndexResult.steps.map((s) => s.applied?.join(", ") ?? s.name),
      });
    }
  }

  private async checkForCheckpoint(synchronizer: ParallelFileSynchronizer): Promise<boolean> {
    const checkpoint = await synchronizer.loadCheckpoint();
    if (checkpoint) {
      console.error(`[Reindex] Resuming from checkpoint: ${checkpoint.processedFiles.length} files already processed`);
      return true;
    }
    return false;
  }

  // ── Scoped force ─────────────────────────────────────────

  /**
   * Turn a scoped force's selector into snapshot entries marked stale, so the
   * change detection below reports those files as MODIFIED and the ordinary
   * modified-file path re-chunks them: points deleted by path, new chunks
   * embedded and upserted, codegraph rows replaced by the walker's
   * DELETE+INSERT, enrichment run for their chunks only. Nothing outside the
   * selection is touched and no new collection is built.
   *
   * The marks are persisted BEFORE any point is deleted — that is the crash
   * safety. A run that dies after this leaves the files stale on disk, so the
   * next run of any kind, auto-update included, re-chunks them; a delete that
   * fails keeps its stale mark through `retainPrevious`. Returns how many
   * indexed files the selector picked.
   */
  private async invalidateRechunkWorkSet(ctx: ReindexContext, selector: RechunkFileSelector): Promise<number> {
    const base = ctx.absolutePath;
    const scannedFiles = ctx.currentFiles.map((f) => (f.startsWith(base) ? f.slice(base.length + 1) : f));
    const workSet = selectRechunkWorkSet({
      selector,
      scannedFiles,
      indexedFiles: ctx.synchronizer.getSnapshotPaths(),
      projectRoot: base,
    });
    await ctx.synchronizer.invalidateEntries(workSet);
    pipelineLog.reindexPhase("RECHUNK_SCOPED", { files: workSet.length, selector });
    return workSet.length;
  }

  // ── Index hole repair ────────────────────────────────────
  /**
   * Re-ingest index holes — snapshot files that hold no points (GitHub #10).
   * Their content is unchanged, so change detection alone would skip them
   * forever. Marked stale through the scoped force's own path
   * (`invalidateEntries`), they re-chunk as MODIFIED files, crash-safe the
   * same way.
   *
   * The count-level verdict gates the scan: only when the snapshot lists more
   * files than the persisted stats saw in the points does this scroll the
   * collection's `relativePath` values (one payload field, no vectors) to name
   * the holes. Runs before any other snapshot write of this run, while the
   * stats written after the previous run's seal still describe this snapshot.
   * `relativePath` rather than its keyword twin: every chunk point carries it,
   * whatever the collection's schema version. Returns how many files were
   * marked.
   */
  private async repairIndexHoles(ctx: ReindexContext): Promise<number> {
    const pointFileCount = readPointFileCount(this.snapshotDir, ctx.collectionName);
    if (pointFileCount === undefined) return 0;
    const quarantineStore = new QuarantineStore(this.snapshotDir, ctx.collectionName);
    const quarantinedPaths = new Set((await quarantineStore.load()).keys());
    const holeCount = await countIndexHoles(this.snapshotDir, ctx.collectionName, {
      pointFileCount,
      quarantinedCount: quarantinedPaths.size,
    });
    if (!holeCount) return 0;

    const base = ctx.absolutePath;
    const holes = selectIndexHolePaths({
      snapshotPaths: [...ctx.synchronizer.getSnapshotPaths()],
      scannedPaths: ctx.currentFiles.map((f) => (f.startsWith(base) ? f.slice(base.length + 1) : f)),
      indexedPaths: new Set(await this.qdrant.scrollFieldValues(ctx.targetCollection, "relativePath")),
      skippedPaths: await new SkippedFileStore(this.snapshotDir, ctx.collectionName).paths(),
      quarantinedPaths,
    });
    const marked = await ctx.synchronizer.invalidateEntries(holes);
    pipelineLog.reindexPhase("INDEX_HOLES_REPAIR", { counted: holeCount, marked });
    return marked;
  }

  /**
   * Re-chunk every file whose declared-test classification moved since the
   * last run (bd tea-rags-mcp-52wk3.10). `payload.isTest` and `skippedAs` are
   * stamped per point, and an unchanged file is never re-chunked — so when
   * `lib.rs` gains or loses `#[cfg(test)] mod testutil;`, `testutil.rs` itself
   * did not change and would keep its old classification forever. The
   * symmetric difference against the set the previous snapshot recorded is
   * marked stale exactly as a scoped force marks its selection, and comes out
   * of change detection as MODIFIED. A snapshot that recorded no set reads as
   * empty: the first run after the upgrade re-chunks the files now declared.
   */
  private async invalidateDeclaredTestFileFlips(ctx: ReindexContext): Promise<void> {
    const previous = new Set(ctx.synchronizer.previousDeclaredTestFiles());
    const current = new Set(ctx.declaredTestFiles);
    const flipped = [
      ...ctx.declaredTestFiles.filter((path) => !previous.has(path)),
      ...[...previous].filter((path) => !current.has(path)),
    ];
    if (flipped.length === 0) return;
    const marked = await ctx.synchronizer.invalidateEntries(flipped);
    pipelineLog.reindexPhase("DECLARED_TEST_FILES_FLIPPED", { files: flipped.length, marked });
  }

  // ── Change detection ─────────────────────────────────────

  private async detectFileChanges(ctx: ReindexContext): Promise<FileChanges> {
    pipelineLog.stageStart("scan");
    const changes = await ctx.synchronizer.detectChanges(ctx.currentFiles);
    pipelineLog.stageEnd("scan");
    return changes;
  }

  /**
   * Quarantined paths to retry this pass: still on disk and not already queued
   * as added/modified (those are re-walked anyway). Excludes dead paths so a
   * deleted poison file doesn't get re-attempted forever.
   */
  private async computeQuarantineRetry(
    store: QuarantineStore,
    ctx: ReindexContext,
    changes: FileChanges,
  ): Promise<string[]> {
    const quarantined = Array.from((await store.load()).keys());
    const queued = new Set([...changes.added, ...changes.modified]);
    // ctx.currentFiles are absolute; quarantine keys + changes are relative to
    // the codebase root. Normalize to relative before intersecting.
    const base = ctx.absolutePath;
    const current = new Set(ctx.currentFiles.map((f) => (f.startsWith(base) ? f.slice(base.length + 1) : f)));
    return quarantined.filter((p) => current.has(p) && !queued.has(p));
  }

  /**
   * The scan stage of an incremental run: checkpoint notice, change
   * detection, and the poison-pill retry set. Writes the per-change counts
   * and `filesRetried` onto `stats`; returns the three values the later
   * stages share — the raw `changes` (the deletion-only check reads its
   * parts), the retry paths, and the quarantine store both the retry filter
   * and the changes leg use.
   */
  private async detectChangesAndRetries(
    ctx: ReindexContext,
    stats: ChangeStats,
    progressCallback?: ProgressCallback,
  ): Promise<{
    changes: FileChanges;
    retryPaths: string[];
    quarantineStore: QuarantineStore;
    skippedFileStore: SkippedFileStore;
  }> {
    const resumeFromCheckpoint = await this.checkForCheckpoint(ctx.synchronizer);

    this.reportScanProgress(progressCallback, resumeFromCheckpoint);

    const changes = await this.detectFileChanges(ctx);
    stats.filesAdded = changes.added.length;
    stats.filesModified = changes.modified.length;
    stats.filesDeleted = changes.deleted.length;
    stats.filesNewlyIgnored = changes.newlyIgnored.length;
    stats.filesNewlyUnignored = changes.newlyUnignored.length;

    // Poison-pill retry: previously-quarantined files that still exist are
    // re-attempted even when their content is unchanged (a tea-rags fix may
    // have shipped, or the file became readable). Computed BEFORE the
    // no-changes / deletion-only early returns so a pure-retry pass is not
    // short-circuited.
    // Alias, not the versioned target: quarantine survives version bumps so a
    // poison-pill file stays quarantined across a force reindex.
    const quarantineStore = new QuarantineStore(this.snapshotDir, ctx.collectionName);
    const retryPaths = await this.computeQuarantineRetry(quarantineStore, ctx, changes);
    stats.filesRetried = retryPaths.length;
    // Deterministic skips are never retried; a path that left the index (deleted
    // or newly ignored) leaves the skip record too, even on a deletion-only pass.
    const skippedFileStore = new SkippedFileStore(this.snapshotDir, ctx.collectionName);
    await skippedFileStore.clearMany([...changes.deleted, ...changes.newlyIgnored]);
    return { changes, retryPaths, quarantineStore, skippedFileStore };
  }

  // ── Store repair ─────────────────────────────────────────

  /**
   * Bring provider stores back in line with the code before the run's own
   * enrichment, narrowing the recovery handoff to the files this repair will
   * walk (bd tea-rags-mcp-fxio5 → narrowDeferredChunkHandoff → forced repair
   * pass). Returns how many files the repair walked and the narrowed handoff
   * that seeds whichever run closes it.
   */
  private async repairProviderStores(
    ctx: ReindexContext,
    recoveryHandoff: DeferredChunkRecoveryHandoff | undefined,
    changes: FileChanges,
    retryPaths: string[],
    /** A `--force-enrichments` sync leg's providers left to the recompute (bd tea-rags-mcp-b4drg). */
    recomputeDeferral?: RepairPassRecomputeDeferral,
  ): Promise<{ repaired: number; deferredChunkHandoff: DeferredChunkRecoveryHandoff }> {
    // Bring provider stores back in line with the code before the run's own
    // enrichment (bd tea-rags-mcp-6goqa). Deliberately ABOVE both early
    // returns (bd tea-rags-mcp-gvw8h): the one run that could notice a
    // drifted store — nothing changed, nothing to chunk — was the one run
    // that skipped the check, so a repository that went quiet never healed
    // and no amount of re-running the reindex fixed it.
    //
    // What a repair still needs is the finalize that rebuilds the derived
    // tables and closes the run it opened. Below, each early return drives
    // that itself through `finalizeRepairedRun`, and pays nothing when the
    // stores already matched. Silent either way: the cost shows up as time,
    // not as a message. Hashes come from the scan detectChanges just did, so
    // nothing is re-read.
    //
    // Chunks pre-reindex recovery handed to this run (bd tea-rags-mcp-fxio5)
    // are narrowed to what the repair will walk, then walked by it and seeded
    // into whichever run closes it — the finalize below or the chunk pipeline.
    // A file this run re-chunks is dropped first: its stored points are
    // replaced, so the handed-off ids are stale, and its fresh chunks reach the
    // deferred pass through the pipeline anyway. A seeded chunk whose file is
    // never walked would be stamped `enrichedAt` over an empty overlay.
    const scannedHashes = ctx.synchronizer.getCurrentFileHashes();
    const deferredChunkHandoff = this.narrowDeferredChunkHandoff(
      recoveryHandoff,
      scannedHashes,
      [...changes.added, ...changes.modified, ...retryPaths],
      ctx.absolutePath,
    );
    const repaired = await this.enrichment.runRepairPass(
      ctx.targetCollection,
      ctx.absolutePath,
      scannedHashes,
      deferredChunkHandoffPaths(deferredChunkHandoff),
      undefined,
      undefined,
      recomputeDeferral,
    );
    return { repaired, deferredChunkHandoff };
  }

  /**
   * Fix the providers this run enriches and completes once the deferral is
   * settled (bd tea-rags-mcp-b4drg): every provider but the ones a
   * `--force-enrichments` sync leg still leaves to the recompute after the
   * repair pass had its say. With none deferred — every path but that sync leg
   * — `runProviderKeys` stays undefined and the run is exactly what it was.
   *
   * What a deferred provider still gets here: the deletion hook
   * (`EnrichmentCoordinator#notifyDeletions` asks every provider, run or not)
   * and the repair pass's orphan prune — the recompute's selector-forced
   * repair prunes nothing, so dropping either would leave deleted files' graph
   * rows standing. What it does NOT get: per-file streaming, a finalize, the
   * codegraph heal, its terminal markers, or `completeCollection`. Skipping the
   * last is legal only because the recompute's own run completes the
   * collection in the same operation (`EnrichmentCoordinator#completeRun`).
   * Should the recompute throw first, nothing is lost: the store is behind the
   * tree on exactly the files this leg changed, so the next run's drift repair
   * re-extracts them, recovery picks up their unenriched points, and that run's
   * completion closes the collection.
   */
  private settleRecomputeDeferral(ctx: ReindexContext, deferredProviderKeys: ReadonlySet<string>): void {
    if (deferredProviderKeys.size === 0) return;
    ctx.runProviderKeys = this.enrichment.providerKeys.filter((key) => !deferredProviderKeys.has(key));
    pipelineLog.reindexPhase("SYNC_LEG_PROVIDERS_DEFERRED", {
      deferred: [...deferredProviderKeys],
      enriched: ctx.runProviderKeys,
    });
  }

  // ── Parallel processing ──────────────────────────────────

  /**
   * Open the processing context the changes leg streams into; the leg itself
   * is `executeReindexPipelines`.
   */
  private initChangesProcessing(
    ctx: ReindexContext,
    /**
     * File-progress denominator = the DELTA that will actually stream, not the
     * full scan: currentFiles.length rendered a 4.5k-file incremental as
     * "2458/25531 (10%)" with a whole-repo ETA (tea-rags-mcp-d0aqv).
     */
    changedFileCount: number,
    quarantineStore: QuarantineStore,
    deferredChunkHandoff: DeferredChunkRecoveryHandoff,
    chunkSizeOverride?: number,
  ): ProcessingContext {
    const pCtx = this.initProcessing(
      ctx.targetCollection,
      ctx.absolutePath,
      ctx.scanner,
      chunkSizeOverride,
      changedFileCount,
      undefined,
      ctx.runProviderKeys,
      ctx.statsRefreshDeferred,
    );
    // `initProcessing` just ran `beginRun`. Seed the recovery handoff into that
    // run before any batch or its completion reads the deferred chunk map; the
    // repair pass has already walked these files (bd tea-rags-mcp-fxio5).
    this.enrichment.seedDeferredChunks(pCtx.enrichmentRun, deferredChunkHandoff);
    // Embed-phase poison-pill isolation (shares the read/parse quarantine store).
    pCtx.chunkPipeline.setQuarantineStore(quarantineStore);
    return pCtx;
  }

  /**
   * The changes leg proper: heartbeat, processing context, the parallel
   * chunk/delete pipelines, and the finalize that closes the run. Owns the
   * partial-status downgrade when the delete leg could not reconcile a path.
   */
  private async executeChangesLeg(
    ctx: ReindexContext,
    changes: FileChanges,
    retryPaths: string[],
    stores: { quarantineStore: QuarantineStore; skippedFileStore: SkippedFileStore },
    deferredChunkHandoff: DeferredChunkRecoveryHandoff,
    stats: ChangeStats,
    startTime: number,
    progressCallback: ProgressCallback | undefined,
    chunkSizeOverride?: number,
  ): Promise<ChangeStats> {
    this.startHeartbeat(ctx.targetCollection);
    const { quarantineStore, skippedFileStore } = stores;
    const processingCtx = this.initChangesProcessing(
      ctx,
      [...changes.added, ...changes.modified, ...retryPaths].length,
      quarantineStore,
      deferredChunkHandoff,
      chunkSizeOverride,
    );
    const {
      chunksAdded,
      chunksDeleted,
      chunkMap,
      filesSkippedDueToDeleteFailure,
      filesFailedToDelete,
      deletionOutcome,
    } = await executeReindexPipelines({
      qdrant: this.qdrant,
      targetCollection: ctx.targetCollection,
      absolutePath: ctx.absolutePath,
      changes,
      retryPaths,
      quarantineStore,
      skippedFileStore,
      processingCtx,
      deleteConfig: this.deleteConfig,
      enableGitMetadata: this.config.enableGitMetadata === true,
      fileConcurrency: this.tuning.fileConcurrency,
      notifyDeletions: async (paths) => this.enrichment.notifyDeletions(paths, ctx.targetCollection),
      progressCallback,
    });
    stats.chunksAdded = chunksAdded;
    stats.chunksDeleted = chunksDeleted;
    if (filesSkippedDueToDeleteFailure !== undefined && filesSkippedDueToDeleteFailure > 0) {
      stats.filesSkippedDueToDeleteFailure = filesSkippedDueToDeleteFailure;
      stats.status = "partial";
    }
    if (filesFailedToDelete !== undefined && filesFailedToDelete > 0) {
      stats.filesFailedToDelete = filesFailedToDelete;
      stats.status = "partial";
    }

    this.stopHeartbeat();
    // Every path whose delete failed still has its old chunks in the index —
    // a removed file never left it, a modified file's re-ingest was skipped
    // by the coordinator. Its snapshot entry stays as the previous run left
    // it, so the next run detects it again and retries (bd tea-rags-mcp-ti1oa).
    // A file a non-quarantinable runtime error dropped is unreconciled too: its
    // entry stays as the previous run saved it (absent for an added file), so
    // the next run reports it changed and re-ingests it (bd tea-rags-mcp-muj77).
    const runtimeSkipped = await skippedFileStore.retryablePaths();
    if (runtimeSkipped.size > 0) stats.runtimeSkippedFiles = runtimeSkipped.size;
    const unreconciled = new Set([...(deletionOutcome?.failed ?? []), ...runtimeSkipped]);
    await this.finalizeReindex(ctx, processingCtx, chunkMap, stats, startTime, unreconciled);
    return stats;
  }

  // ── Finalization ─────────────────────────────────────────

  private async finalizeReindex(
    ctx: ReindexContext,
    processingCtx: ProcessingContext,
    chunkMap: Map<string, ChunkLookupEntry[]>,
    stats: ChangeStats,
    startTime: number,
    unreconciled: ReadonlySet<string>,
  ): Promise<void> {
    const enrichmentResult = await this.completePipeline(
      processingCtx,
      chunkMap,
      this.reindexSealSpec(ctx, { snapshot: true, retainPrevious: unreconciled }),
    );
    stats.enrichmentStatus = enrichmentResult.status;
    stats.enrichmentMetrics = enrichmentResult.metrics;
    stats.durationMs = Date.now() - startTime;

    if (isDebug()) {
      console.error(
        `[Reindex] Complete: ${stats.filesAdded} added, ` +
          `${stats.filesModified} modified, ${stats.filesDeleted} deleted${
            stats.filesNewlyIgnored > 0 ? `, ${stats.filesNewlyIgnored} newly ignored` : ""
          }${
            stats.filesNewlyUnignored > 0 ? `, ${stats.filesNewlyUnignored} newly unignored` : ""
          }. Created ${stats.chunksAdded} chunks in ${(stats.durationMs / 1000).toFixed(1)}s`,
      );
    }
  }

  /**
   * How every reindex return seals its run, whatever work it did — the order
   * (marker → snapshot/checkpoint → registry) is `BaseIndexingPipeline#sealRun`'s:
   * mark the collection complete, optionally re-stamp the snapshot, drop the
   * checkpoint, record the registry entry. No promote step: an incremental run
   * writes into the collection the alias already serves.
   *
   * The registry entry is part of closing a run, not of the changes path
   * (bd tea-rags-mcp-zf3x0). It says which commit, when, and how many points
   * the index represents, and `CommitDriftMonitor` reads that git block back.
   * While only the changes path wrote it, the commit axis stayed pinned to
   * whichever run last had a file to chunk: a repository that went quiet — or
   * one whose run only deleted files, which moves the point count and the
   * commit just as much as adding does — reported drift forever, and the
   * reindex that would have cleared it was precisely the run taking an early
   * return. Address it by the ALIAS (`collectionName`), matching the force
   * path; the marker addresses the versioned target.
   *
   * `snapshot: false` belongs to the zero-change return alone — there the
   * stored file list already matches disk, so rewriting it is pure cost.
   *
   * `retainPrevious` names paths this run left out of line with disk; their
   * snapshot entries stay as the previous run saved them, so the next run
   * retries them (bd tea-rags-mcp-ti1oa).
   */
  private reindexSealSpec(
    ctx: ReindexContext,
    { snapshot, retainPrevious }: { snapshot: boolean; retainPrevious?: ReadonlySet<string> },
  ): IndexingRunSealSpec {
    return {
      targetCollection: ctx.targetCollection,
      collectionAlias: ctx.collectionName,
      absolutePath: ctx.absolutePath,
      ...(ctx.collectionRun
        ? { routedEntry: { registryExtras: ctx.collectionRun.registryExtras, filesCount: ctx.currentFiles.length } }
        : {}),
      persist: async () => {
        if (snapshot) {
          await ctx.synchronizer.updateSnapshot(ctx.currentFiles, undefined, {
            ...(retainPrevious && retainPrevious.size > 0 ? { retainPrevious } : {}),
            declaredTestFiles: ctx.declaredTestFiles,
          });
        }
        await ctx.synchronizer.deleteCheckpoint();
      },
    };
  }

  /**
   * Close a run whose only work was the repair (bd tea-rags-mcp-gvw8h).
   *
   * A repair writes base rows and leaves every provider it touched mid-run. The
   * finalize is what turns those rows back into the derived tables
   * (`cg_symbols_cycles`, `cg_symbols_metrics`), writes the terminal markers, and
   * releases the per-run state — the reason the repair could not simply be moved
   * above the early returns on its own.
   *
   * Nothing repaired means nothing drifted, so the untouched-repository path —
   * the one that runs on every no-op reindex — returns here before paying for a
   * completion pass it has no use for.
   *
   * A failure is reported the way every other enrichment failure is: through the
   * terminal markers and the log, not by failing a reindex that otherwise
   * succeeded (mirrors `startEnrichment`'s background catch).
   *
   * Returns whether a finalize ran to completion — and with it every
   * provider's whole-collection work (`completeCollectionUnlessFinalized`).
   */
  private async finalizeRepairedRun(
    ctx: ReindexContext,
    stats: ChangeStats,
    repaired: number,
    /** The narrowed recovery handoff whose files this repair walked (bd tea-rags-mcp-fxio5). */
    deferredChunkHandoff: DeferredChunkRecoveryHandoff,
    /**
     * A provider's derived tables were pruned by an earlier deletion and not yet
     * recomputed (bd tea-rags-mcp-dy852): finalize even though nothing was
     * repaired. Only the no-change branch passes it — the deletion-only fast
     * path is the run that pruned, and stays closed.
     */
    staleDerived = false,
  ): Promise<boolean> {
    if (repaired === 0 && !staleDerived) return false;
    pipelineLog.reindexPhase("REPAIR_FINALIZE_START", {
      repaired,
      ...(staleDerived ? { staleDerived: true } : {}),
      collection: ctx.targetCollection,
    });
    try {
      // Only a `--force-enrichments` sync leg narrows the run or defers its
      // statistics refresh; every other path calls exactly as it always did.
      stats.enrichmentMetrics = ctx.statsRefreshDeferred
        ? await this.enrichment.runFinalizeOnly(
            ctx.absolutePath,
            ctx.targetCollection,
            deferredChunkHandoff,
            ctx.runProviderKeys,
            true,
          )
        : await this.enrichment.runFinalizeOnly(ctx.absolutePath, ctx.targetCollection, deferredChunkHandoff);
      stats.enrichmentStatus = "completed";
      return true;
    } catch (error) {
      console.error("[Reindex] Repair finalize failed:", error);
      stats.enrichmentStatus = "failed";
      return false;
    }
  }

  /**
   * The whole-collection work a finalize ends with, owed by the early returns
   * that ran none (bd tea-rags-mcp-l1ot.2). Codegraph's co-change sub-graph is
   * a function of HEAD and the working tree's deletions — both of which a
   * deletion-only run, or a run whose HEAD moved with no indexed file changed,
   * can move — yet only a finalize rebuilt it, so a committed `git rm` left the
   * deleted file's pairs standing. A finalize that completed already ran it —
   * `EnrichmentCoordinator#completeRun` asks the same seam on the main thread
   * once that run settles (bd tea-rags-mcp-vtuu4) — so asking again would only
   * pay a second skip check; a finalize that threw never reached it, and this
   * ask is the run's only one.
   */
  private async completeCollectionUnlessFinalized(ctx: ReindexContext, finalized: boolean): Promise<void> {
    if (finalized) return;
    await this.enrichment.runCollectionCompletion(ctx.absolutePath, ctx.targetCollection, ...runProviderKeysArg(ctx));
  }

  /**
   * The no-changes early return: nothing to chunk, nothing to delete. Still
   * owes the repair finalize (a deletion-only run may have pruned derived
   * tables it never recomputed) and the seal, without rewriting a snapshot
   * that already matches disk.
   */
  private async finalizeNoChangesRun(
    ctx: ReindexContext,
    stats: ChangeStats,
    startTime: number,
    repaired: number,
    deferredChunkHandoff: DeferredChunkRecoveryHandoff,
  ): Promise<ChangeStats> {
    // A deletion-only run prunes the derived codegraph tables and leaves
    // them stale rather than paying the recompute on its fast path (bd
    // tea-rags-mcp-dy852). This branch is the next run that has nothing to
    // chunk, so it owes that finalize even when the repair found nothing.
    const staleDerived =
      repaired === 0 && (await this.enrichment.hasStaleDerivedState(ctx.targetCollection, ...runProviderKeysArg(ctx)));
    const finalized = await this.finalizeRepairedRun(ctx, stats, repaired, deferredChunkHandoff, staleDerived);
    await this.completeCollectionUnlessFinalized(ctx, finalized);
    // No snapshot: nothing changed, so the stored file list already matches
    // what is on disk.
    await this.sealRun(this.reindexSealSpec(ctx, { snapshot: false }));
    stats.durationMs = Date.now() - startTime;
    return stats;
  }

  /**
   * The deletion-only early return: deletions need no pipeline and no
   * enrichment, but a repair on THIS run still owes its finalize, and the
   * run still owes its seal (with a snapshot — the file list moved).
   */
  private async finalizeDeletionOnlyRun(
    ctx: ReindexContext,
    changes: FileChanges,
    stats: ChangeStats,
    startTime: number,
    progressCallback: ProgressCallback | undefined,
    repaired: number,
    deferredChunkHandoff: DeferredChunkRecoveryHandoff,
  ): Promise<ChangeStats> {
    await this.executeDeletionOnly(ctx, changes, stats, progressCallback);
    // Removing files needs no enrichment, which is what this path is for —
    // but a repair on THIS run does, so the finalize below overwrites
    // "skipped" exactly when it had something to finalize.
    stats.enrichmentStatus = "skipped";
    const finalized = await this.finalizeRepairedRun(ctx, stats, repaired, deferredChunkHandoff);
    await this.completeCollectionUnlessFinalized(ctx, finalized);
    await this.sealRun(this.reindexSealSpec(ctx, { snapshot: true }));
    stats.durationMs = Date.now() - startTime;
    return stats;
  }

  // ── Deletion-only fast path ─────────────────────────────

  private async executeDeletionOnly(
    ctx: ReindexContext,
    changes: FileChanges,
    stats: ChangeStats,
    progressCallback?: ProgressCallback,
  ): Promise<void> {
    const filesToDelete = [...changes.deleted, ...changes.newlyIgnored];

    pipelineLog.reindexPhase("DELETE_ONLY_START", { files: filesToDelete.length });

    await this.qdrant.pauseOptimizer(ctx.targetCollection);

    let outcome: DeletionOutcome;
    try {
      outcome = await performDeletion(
        this.qdrant,
        ctx.targetCollection,
        filesToDelete,
        this.deleteConfig,
        progressCallback,
        // Same provider-notification hook as the parallel path — the
        // deletion-only branch must not skip it.
        async (paths) => this.enrichment.notifyDeletions(paths, ctx.targetCollection),
      );
    } finally {
      await this.qdrant.resumeOptimizer(ctx.targetCollection).catch((err) => {
        if (isDebug()) console.error(`[Reindex] resumeOptimizer failed (next reindex will heal):`, err);
      });
    }

    if (!outcome.isFullSuccess()) {
      throw new PartialDeletionError(outcome);
    }
    stats.chunksDeleted = outcome.chunksDeleted;

    pipelineLog.reindexPhase("DELETE_ONLY_COMPLETE", {
      files: filesToDelete.length,
      chunksDeleted: outcome.chunksDeleted,
    });

    if (isDebug()) {
      console.error(
        `[Reindex] Deletion-only: removed ${filesToDelete.length} files (${outcome.chunksDeleted} chunks), skipping enrichment`,
      );
    }
  }

  // ── Helpers ──────────────────────────────────────────────

  private initChangeStats(): ChangeStats {
    return {
      filesAdded: 0,
      filesModified: 0,
      filesDeleted: 0,
      filesNewlyIgnored: 0,
      filesNewlyUnignored: 0,
      filesRetried: 0,
      chunksAdded: 0,
      chunksDeleted: 0,
      durationMs: 0,
      status: "completed",
    };
  }

  private hasNoChanges(stats: ChangeStats): boolean {
    return (
      stats.filesAdded === 0 && stats.filesModified === 0 && stats.filesDeleted === 0 && stats.filesNewlyIgnored === 0
    );
  }

  private reportScanProgress(progressCallback: ProgressCallback | undefined, resume: boolean): void {
    progressCallback?.({
      phase: "scanning",
      current: 0,
      total: 100,
      percentage: 0,
      message: resume ? "Resuming from checkpoint..." : "Scanning for changes...",
    });
  }

  /**
   * The part of a recovery handoff this run can settle (bd tea-rags-mcp-fxio5).
   *
   * Files this run re-chunks go first: their stored points are replaced, so the
   * handed-off chunk ids no longer exist, and mixing their stale line ranges
   * into the file's fresh entries would let the deferred pass join a symbol to
   * a deleted chunk. The coordinator then keeps only what its repair walks.
   */
  private narrowDeferredChunkHandoff(
    handoff: DeferredChunkRecoveryHandoff | undefined,
    scanned: ReadonlyMap<string, string>,
    rechunkedPaths: readonly string[],
    root: string,
  ): DeferredChunkRecoveryHandoff {
    if (!handoff || handoff.size === 0) return new Map();
    const rechunked = new Set(rechunkedPaths);
    const untouched = new Map<string, ReadonlyMap<string, ChunkLookupEntry[]>>();
    for (const [providerKey, entriesByPath] of handoff) {
      const kept = new Map([...entriesByPath].filter(([relPath]) => !rechunked.has(relPath)));
      if (kept.size > 0) untouched.set(providerKey, kept);
    }
    return this.enrichment.narrowDeferredChunkHandoff(untouched, scanned, root);
  }
}

/**
 * The trailing `onlyProviderKeys` argument of a coordinator call, present only
 * when a `--force-enrichments` sync leg narrowed the run (bd
 * tea-rags-mcp-b4drg) — every other path calls exactly as it always did.
 */
function runProviderKeysArg(ctx: ReindexContext): [] | [readonly string[]] {
  return ctx.runProviderKeys ? [ctx.runProviderKeys] : [];
}

/** A handoff's relPaths per provider — the forced paths `runRepairPass` walks. */
function deferredChunkHandoffPaths(handoff: DeferredChunkRecoveryHandoff): Map<string, ReadonlySet<string>> {
  return new Map(
    [...handoff].map(([providerKey, entriesByPath]): [string, ReadonlySet<string>] => [
      providerKey,
      new Set(entriesByPath.keys()),
    ]),
  );
}
