/**
 * IngestFacade — public delegation surface for codebase indexing.
 *
 * The facade does two things: wire the ingest pipeline at construction
 * time, then delegate every public method to IndexingOps. All pipeline
 * work (index / reindex branching, status queries, clearIndex, stats
 * refresh) lives in IndexingOps.
 */

import { homedir } from "node:os";
import { join } from "node:path";

import type { GraphDbClientPool } from "../../../adapters/duckdb/pool.js";
import type { EmbeddingProvider } from "../../../adapters/embeddings/base.js";
import type { StatsCache } from "../../../adapters/filesystem/stats-cache.js";
import type { QdrantManager } from "../../../adapters/qdrant/client.js";
import type { EmbeddingModelGuardPort } from "../../../adapters/qdrant/ports.js";
import { selectLanguages } from "../../../contracts/language-selector.js";
import { selectProviderKeys } from "../../../contracts/provider-selector.js";
import type { RustcDriverPresenceProbe } from "../../../contracts/rustc-driver-status.js";
import type {
  IndexCollectionRun,
  SubCollectionDocReferenceRefreshOutcome,
} from "../../../contracts/types/collection-run.js";
import type { EmbeddingStampHealthReader } from "../../../contracts/types/embedding-stamp-health.js";
import type { EnrichmentExecutor, IndexRunDaemonGuard } from "../../../contracts/types/enrichment-executor.js";
import type { DeclaredTestFileFinder, LanguageCodeVersions } from "../../../contracts/types/language.js";
import type { LlamaServerPoolHealthReader } from "../../../contracts/types/llama-server-pool-health.js";
import type { DocDriftIgnoreLookup } from "../../../contracts/types/project-config.js";
import type { EnrichmentProvider } from "../../../contracts/types/provider.js";
import type { ChunkSetBumpScopes } from "../../../contracts/types/rechunk.js";
import type { StatsAccumulatorDescriptor } from "../../../contracts/types/stats-accumulator.js";
import type { PayloadSignalDescriptor } from "../../../contracts/types/trajectory.js";
import type { RerankerPort } from "../../../domains/explore/index.js";
import type { SynchronizerTuning } from "../../../domains/ingest/index.js";
import { CollectionIndexingLock } from "../../../domains/ingest/infra/index.js";
import { IndexPipeline } from "../../../domains/ingest/operations/indexing.js";
import { ReindexPipeline } from "../../../domains/ingest/operations/reindexing.js";
import type { PipelineRegistryDeps, PipelineTuning } from "../../../domains/ingest/pipeline/base.js";
import type { ChunkerPoolFactory } from "../../../domains/ingest/pipeline/chunker/infra/pool.js";
import { SELECTABLE_LANGUAGES } from "../../../domains/ingest/pipeline/chunker/language-config/index.js";
import { EnrichmentApplier } from "../../../domains/ingest/pipeline/enrichment/applier.js";
import type { BlobReaderFactory } from "../../../domains/ingest/pipeline/enrichment/chunk-phase.js";
import type { CodegraphPayloadHealRunner } from "../../../domains/ingest/pipeline/enrichment/codegraph-payload-heal.js";
import type { CodegraphStorageCompactionRunner } from "../../../domains/ingest/pipeline/enrichment/completion-runner.js";
import { EnrichmentCoordinator } from "../../../domains/ingest/pipeline/enrichment/coordinator.js";
import { InlineEnrichmentExecutor } from "../../../domains/ingest/pipeline/enrichment/executor/index.js";
import { EnrichmentRecovery } from "../../../domains/ingest/pipeline/enrichment/recovery.js";
import type { DeletionConfig } from "../../../domains/ingest/sync/deletion/strategy.js";
import type {
  CollectionFootprintFactory,
  CollectionFootprintPurger,
} from "../../../domains/maintenance/footprint/index.js";
import type { CollectionRegistry } from "../../../domains/maintenance/registry/index.js";
import type { ResidualCalibrationReport } from "../../../domains/trajectory/codegraph/residual/residual-calibration.js";
import type { ResidualPassMode, ResidualPassReport } from "../../../domains/trajectory/codegraph/residual/types.js";
import { StaticPayloadBuilder } from "../../../domains/trajectory/static/index.js";
import type {
  ChangeStats,
  ChunkerConfig,
  EnrichmentProgressCallback,
  IndexOptions,
  IndexStats,
  IndexStatus,
  IngestCodeConfig,
  ProgressCallback,
  TrajectoryIngestConfig,
} from "../../../types.js";
import { InvalidParameterError } from "../../public/errors.js";
import { createPathCollectionResolver, type PathCollectionResolver } from "../collection-resolver.js";
import { enrichmentAlgorithmVersions } from "../composition.js";
import { createCodegraphPayloadHealRunner } from "../infra/codegraph-payload-heal-runner.js";
import { createIngestDependencies } from "../ingest-dependencies.js";
import { IndexingOps, type IndexDriftConsumptionResetter, type ResidualRunOptions } from "../ops/indexing-ops.js";
import type { ResidualResolutionOps } from "../ops/residual-resolution-ops.js";
import { WorktreeSeedOps } from "../ops/worktree-seed-ops.js";

type ModelInfo = { model: string; contextLength: number; dimensions: number };

export interface IngestFacadeDeps {
  qdrant: QdrantManager;
  embeddings: EmbeddingProvider;
  /** Identity of the config `embeddings` was built from — what stored recipe thresholds are valid for. */
  embeddingIdentity?: string;
  config: IngestCodeConfig;
  trajectoryConfig: TrajectoryIngestConfig;
  statsCache?: StatsCache;
  allPayloadSignals?: PayloadSignalDescriptor[];
  statsAccumulators?: readonly StatsAccumulatorDescriptor[];
  reranker?: RerankerPort;
  deleteConfig?: DeletionConfig;
  pipelineTuning?: PipelineTuning;
  syncTuning?: SynchronizerTuning;
  snapshotDir?: string;
  modelGuard?: EmbeddingModelGuardPort;
  collectionRegistry?: CollectionRegistry;
  /** Managed llama-server pool state for `infraHealth.embedding.llamaServerPool`; absent → never reported. */
  llamaServerPoolHealth?: LlamaServerPoolHealthReader;
  /** The provider a collection's registry stamp resolves to, for `infraHealth.embedding` (bd tea-rags-mcp-ay678). */
  embeddingsForCollection?: (collectionName: string) => Promise<EmbeddingProvider | undefined>;
  /** Why a collection's registry embedding stamp does not resolve, for `infraHealth.embeddingStamp` (bd tea-rags-mcp-csprg). */
  embeddingStampFailure?: EmbeddingStampHealthReader;
  /** Whether a rustc driver is on disk now (bd tea-rags-mcp-hjbow.9). Absent → status reports the persisted driver status. */
  rustcDriverPresence?: RustcDriverPresenceProbe;
  /** The project's docDrift.ignore scopes of a collection, for the status doc drift line. Absent → none. */
  docDriftIgnoreLookup?: DocDriftIgnoreLookup;
  teaRagsVersion?: string;
  /**
   * Per-language code versions of this build (bd tea-rags-mcp-frwka), from
   * `createComposition`. Stamped onto the registry entry by the runs that
   * actually rebuild a language layer; omitted → nothing is stamped.
   */
  languageCodeVersions?: ReadonlyMap<string, LanguageCodeVersions>;
  /**
   * Declared scope of each chunk-set bump (bd tea-rags-mcp-j4oww), from
   * `createComposition`. Lets a scoped force advance the chunk-set stamps its
   * selection covered; omitted → every bump reads as unscoped.
   */
  languageChunkSetBumpScopes?: ReadonlyMap<string, ChunkSetBumpScopes>;
  /**
   * Drift report re-armed after every run (bd tea-rags-mcp-p0phi). Forwarded
   * to IndexingOps, which owns the reset points. Omitted → nothing is re-armed.
   */
  driftReporter?: IndexDriftConsumptionResetter;
  /**
   * Full effective env set of this run (canonical keys, code defaults
   * materialized) built by bootstrap via `buildRegistryEnvSnapshot`; persisted
   * verbatim into `CollectionEntry.env` on every successful index (9vpnz).
   */
  envSnapshot?: Record<string, string>;
  /**
   * Full enrichment provider list passed verbatim to EnrichmentCoordinator
   * — single source of truth, owned by the caller (bootstrap). Bootstrap
   * builds this list from `composition.registry.getAllEnrichmentProviders()`
   * and applies config-driven filters (e.g. drops the git provider when
   * `trajectoryConfig.enableGitMetadata` is false). Order matters only for
   * prefetch start time, not for marker-store keying (keys are per provider).
   * Defaults to empty when omitted — IngestFacade does not synthesize
   * providers inline.
   */
  enrichmentProviders?: EnrichmentProvider[];
  /**
   * Per-collection DuckDB pool — present when codegraph is wired.
   * `IndexingOps.clear` / force-reindex paths use it to drop the
   * per-collection DuckDB file alongside the Qdrant collection. Omitted
   * when codegraph is disabled.
   */
  codegraphPool?: GraphDbClientPool;
  /** The residual pass index runs end with. Omitted when codegraph is off for this configuration. */
  residualResolution?: ResidualResolutionOps;
  /**
   * Enrichment dispatch seam (Phase 2 of unified-enrichment-worker-pool plan).
   * When omitted, the facade constructs a default `InlineEnrichmentExecutor`
   * — current behavior preserved for callers that haven't migrated yet
   * (tests, legacy bootstrap paths). When `ingest.tune.enrichmentExecutor`
   * is `"worker"`, bootstrap supplies a `WorkerPoolEnrichmentExecutor`
   * instead and the same coordinator + phases dispatch through it
   * transparently.
   */
  enrichmentExecutor?: EnrichmentExecutor;
  /**
   * Every language's cross-file test declarations, read once per run (bd
   * tea-rags-mcp-52wk3.10). Omitted → nothing declared (tests, fixtures).
   */
  declaredTestFileFinder?: DeclaredTestFileFinder;
  /**
   * Keep-alive guard for the codegraph daemon. Passed to the
   * EnrichmentCoordinator, which holds the daemon alive across chunk-write +
   * enrichment so it cannot idle-die mid-run. Omitted when codegraph is
   * disabled — the coordinator falls back to a no-op guard.
   */
  indexRunDaemonGuard?: IndexRunDaemonGuard;
  /**
   * Run-scoped batch blob reader factory (kc93), built by the composition
   * root from the active VcsGitAdapter (`GIT_ADAPTER`) — the facade never
   * imports a concrete git adapter.
   */
  blobReaderFactory: BlobReaderFactory;
  /**
   * Attempts for the pre-indexing embedding health probe (resilient against
   * event-loop starvation). Forwarded to IndexingOps. Defaults applied there.
   */
  healthCheckRetryAttempts?: number;
  /** Pause between health-probe attempts (ms). Forwarded to IndexingOps. */
  healthCheckRetryDelayMs?: number;
  /**
   * The per-collection footprint the worktree clone copies — lets a first index
   * seed from a registered sibling working tree (bd tea-rags-mcp-k8gac). Seeding
   * is wired only when this, the registry, the stats cache and the payload
   * descriptors are all present; omitted → every first index is an ordinary one.
   */
  footprintFactory?: Pick<CollectionFootprintFactory, "build">;
  /**
   * The footprint purge `clear` runs each sub-collection of a cleared project
   * through (bd tea-rags-mcp-bp46g.6). Omitted → `clear` drops the parent only.
   */
  footprintPurger?: Pick<CollectionFootprintPurger, "purge">;
  /**
   * Builds each run's chunker pool (bd tea-rags-mcp-bbo1h.1). Forwarded onto
   * `IngestDependencies`; omitted → every run forks a fresh `ChunkerPool`, which
   * is what the production composition does. Tests inject a factory that
   * leases warm pools so a run does not pay the worker fork.
   */
  createChunkerPool?: ChunkerPoolFactory;
}

export class IngestFacade {
  private readonly indexingOps: IndexingOps;
  /**
   * Provider keys this slice enriches with — the list `forceEnrichments`
   * selectors are validated against AND the frame this slice's
   * `getIndexStatus` reports enrichment health on (bd tea-rags-mcp-x2u65). It
   * is read, per path, by `get_index_metrics` too, so both surfaces frame on
   * the same project slice (bd tea-rags-mcp-uebug).
   */
  readonly enrichmentProviderKeys: string[];

  constructor(deps: IngestFacadeDeps) {
    this.enrichmentProviderKeys = (deps.enrichmentProviders ?? []).map((p) => p.key);
    /* v8 ignore next 2 -- fallback for backward compat */
    const snapshotDir =
      deps.snapshotDir ?? join(process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags"), "snapshots");

    // ONE resolver for the whole slice. The ops layer and the pipeline must
    // agree on which collection a path means — the run writes what the pipeline
    // resolves and stamps what the ops layer resolves, so two independently
    // built rules would be two chances to disagree (bd tea-rags-mcp-dxa9w).
    // Built here because this is where the full registry is in scope; without a
    // registry both sides fall back to the path hash.
    const registry = deps.collectionRegistry;
    const resolveCollectionForPath = deps.collectionRegistry
      ? createPathCollectionResolver(deps.collectionRegistry)
      : undefined;

    const { enrichment, indexing, reindex, gitTimePeriods, codegraphHeal } = this.buildIngestPipeline(
      deps,
      snapshotDir,
      resolveCollectionForPath,
    );
    this.indexingOps = new IndexingOps({
      qdrant: deps.qdrant,
      embeddings: deps.embeddings,
      ...(deps.embeddingIdentity !== undefined ? { embeddingIdentity: deps.embeddingIdentity } : {}),
      config: deps.config,
      indexing,
      reindex,
      enrichment,
      snapshotDir,
      statsCache: deps.statsCache,
      allPayloadSignals: deps.allPayloadSignals,
      statsAccumulators: deps.statsAccumulators,
      reranker: deps.reranker,
      gitTimePeriods,
      modelGuard: deps.modelGuard,
      codegraphPool: deps.codegraphPool,
      // A cleared project's sub-collections go through the same footprint purge
      // `collections remove` runs (bd tea-rags-mcp-bp46g.6).
      ...(deps.footprintPurger && deps.collectionRegistry
        ? { childFootprintPurger: deps.footprintPurger, childCollectionRegistry: deps.collectionRegistry }
        : {}),
      ...(deps.residualResolution ? { residualResolution: deps.residualResolution } : {}),
      // The residual pass lands after the run's own heal; the same runner heals what it moved.
      ...(codegraphHeal ? { codegraphHeal } : {}),
      healthCheckRetryAttempts: deps.healthCheckRetryAttempts,
      healthCheckRetryDelayMs: deps.healthCheckRetryDelayMs,
      languageVersionStamper: deps.collectionRegistry,
      codegraphEnabledStamper: deps.collectionRegistry,
      embeddingThroughputOptima: deps.collectionRegistry,
      embeddingProducerStarvation: deps.collectionRegistry,
      ...(deps.llamaServerPoolHealth ? { llamaServerPoolHealth: deps.llamaServerPoolHealth } : {}),
      ...(deps.embeddingsForCollection ? { embeddingsForCollection: deps.embeddingsForCollection } : {}),
      ...(deps.embeddingStampFailure ? { embeddingStampFailure: deps.embeddingStampFailure } : {}),
      languageCodeVersions: deps.languageCodeVersions,
      ...(deps.languageChunkSetBumpScopes ? { languageChunkSetBumpScopes: deps.languageChunkSetBumpScopes } : {}),
      // The algorithm revision of each provider this slice enriches with
      // (bd tea-rags-mcp-xi2r9), stamped by the runs that rebuild it for every point.
      trajectoryVersionStamper: deps.collectionRegistry,
      trajectoryAlgorithmVersions: enrichmentAlgorithmVersions(deps.enrichmentProviders ?? []),
      driftReporter: deps.driftReporter,
      ...(resolveCollectionForPath ? { resolveCollectionForPath } : {}),
      // Beside the collection's other per-collection files, so every process
      // sharing this data dir contends on the same path (bd tea-rags-mcp-39xca.13).
      indexingLock: new CollectionIndexingLock({ lockDir: snapshotDir }),
      ...(deps.envSnapshot ? { envSnapshot: deps.envSnapshot } : {}),
      ...(deps.footprintFactory && deps.collectionRegistry && deps.statsCache && deps.allPayloadSignals
        ? {
            worktreeSeed: new WorktreeSeedOps({
              registry: deps.collectionRegistry,
              qdrant: deps.qdrant,
              statsCache: deps.statsCache,
              footprintFactory: deps.footprintFactory,
              snapshotDir,
              ...(deps.modelGuard ? { modelGuard: deps.modelGuard } : {}),
            }),
          }
        : {}),
      // Status reads the persisted rustc driver status against the driver on
      // disk now, naming the recompute by the path's alias (bd tea-rags-mcp-hjbow.9).
      ...(deps.rustcDriverPresence ? { rustcDriverPresence: deps.rustcDriverPresence } : {}),
      ...(deps.docDriftIgnoreLookup ? { docDriftIgnoreLookup: deps.docDriftIgnoreLookup } : {}),
      ...(registry ? { projectAliasForPath: (path: string) => registry.findByPath(path)?.name ?? undefined } : {}),
    });

    // Stats refresh when chunk enrichment finishes. Awaited so the
    // coordinator's allSettled-then chain (itself fire-and-forget) only
    // resolves after the cache is updated — keeps callback semantics
    // observable for tests and ordered for any downstream chain.
    enrichment.onChunkEnrichmentComplete = async (collectionName) => {
      await this.indexingOps.refreshStatsByCollection(collectionName);
    };
  }

  async indexCodebase(
    path: string,
    options?: IndexOptions,
    progressCallback?: ProgressCallback,
    enrichmentProgress?: EnrichmentProgressCallback,
  ): Promise<IndexStats> {
    validateForceEnrichments(options ?? {}, this.enrichmentProviderKeys);
    validateLanguages(options ?? {}, SELECTABLE_LANGUAGES);
    validateRechunkScope(options ?? {});
    return this.indexingOps.run(path, options, progressCallback, enrichmentProgress);
  }

  /** Residual resolution on the current generation (CLI `resolve-codegraph-residual`). */
  async resolveCodegraphResidual(
    path: string,
    model: string,
    options?: ResidualRunOptions & { mode?: ResidualPassMode },
  ): Promise<ResidualPassReport> {
    return this.indexingOps.resolveResidual(path, model, options);
  }

  /** Calibration of the residual model on the static site sample (CLI `resolve-codegraph-residual --calibrate`). */
  async calibrateCodegraphResidual(
    path: string,
    model: string,
    options?: ResidualRunOptions,
  ): Promise<ResidualCalibrationReport> {
    return this.indexingOps.calibrateResidual(path, model, options);
  }

  /** The project's admitted files under this facade's admission, plus its digest (bd tea-rags-mcp-fl2q.2.7). */
  async scanProject(
    path: string,
    options?: Pick<IndexOptions, "extensions" | "ignorePatterns">,
  ): Promise<{ files: string[]; admissionDigest: string }> {
    return this.indexingOps.scanProject(path, options);
  }

  /** See `IndexPipeline#listFilesMissingFromStore`. */
  async listFilesMissingFromStore(
    ...query: Parameters<IndexingOps["listFilesMissingFromStore"]>
  ): ReturnType<IndexingOps["listFilesMissingFromStore"]> {
    return this.indexingOps.listFilesMissingFromStore(...query);
  }

  /** The admission digest `scanProject` reports, without the walk (bd tea-rags-mcp-fl2q.2.9). */
  async admissionDigest(path: string): Promise<string> {
    return this.indexingOps.admissionDigest(path);
  }

  /** Refresh the parent's doc references over its docs sub-collections' files, main unindexed (bd tea-rags-mcp-j4osh). */
  async refreshSubCollectionDocReferences(
    path: string,
    collectionRun: IndexCollectionRun,
  ): Promise<SubCollectionDocReferenceRefreshOutcome> {
    return this.indexingOps.refreshSubCollectionDocReferences(path, collectionRun);
  }

  /** Resolve once the current run's background enrichment has settled (CLI worker). */
  async whenEnrichmentComplete(): Promise<void> {
    return this.indexingOps.whenEnrichmentComplete();
  }

  /** @deprecated Use indexCodebase — it auto-detects incremental reindex */
  async reindexChanges(path: string, progressCallback?: ProgressCallback): Promise<ChangeStats> {
    return this.indexingOps.reindexChanges(path, progressCallback);
  }

  resolveEffectiveChunkSize(modelInfo: ModelInfo | undefined): number {
    return this.indexingOps.resolveEffectiveChunkSize(modelInfo);
  }

  /** The chunker config the next sync of `collectionName` would use; read-only. */
  async resolveChunkerConfig(collectionName: string): Promise<ChunkerConfig> {
    return this.indexingOps.resolveChunkerConfig(collectionName);
  }

  /** `collectionName` → that collection's own status (a sub-collection, bd tea-rags-mcp-k40h7); omitted → the path's. */
  async getIndexStatus(path: string, options?: { collectionName?: string }): Promise<IndexStatus> {
    return this.indexingOps.getStatus(path, options);
  }

  async clearIndex(path: string): Promise<void> {
    return this.indexingOps.clear(path);
  }

  /**
   * Assemble the ingest pipeline — trajectory enrichment providers, the
   * coordinator that drives them, and the two pipelines (full + incremental)
   * that share the coordinator. Synchronous helper; no pipeline logic.
   */
  private buildIngestPipeline(
    deps: IngestFacadeDeps,
    snapshotDir: string,
    resolveCollectionForPath: PathCollectionResolver | undefined,
  ): {
    enrichment: EnrichmentCoordinator;
    indexing: IndexPipeline;
    reindex: ReindexPipeline;
    gitTimePeriods?: { fileMonths: number; chunkMonths: number };
    codegraphHeal?: CodegraphPayloadHealRunner;
  } {
    const { qdrant, embeddings, config, trajectoryConfig, deleteConfig, pipelineTuning, syncTuning } = deps;

    // Providers come from the TrajectoryRegistry via bootstrap (no inline
    // construction here). `trajectoryConfig.enableGitMetadata` filtering
    // already happened upstream — IngestFacade trusts the list as-is.
    const providers: EnrichmentProvider[] = deps.enrichmentProviders ?? [];
    const enrichmentProviderKey = providers.length > 0 ? providers[0].key : undefined;

    const gitTimePeriods = trajectoryConfig.trajectoryGit
      ? {
          fileMonths: trajectoryConfig.trajectoryGit.logMaxAgeMonths,
          chunkMonths: trajectoryConfig.trajectoryGit.chunkMaxAgeMonths,
        }
      : undefined;

    // Resolved above the pipeline because the stats migration recomputes a
    // collection's stats outside any indexing run, and `configTimePeriodMonths`
    // is carried by the walk configuration rather than by the payload — omit it
    // and a migrated stats file loses the window its git signals were read over.
    const ingestDeps = {
      ...createIngestDependencies(
        qdrant,
        snapshotDir,
        new StaticPayloadBuilder(),
        syncTuning,
        config.enableHybridSearch,
        enrichmentProviderKey,
        gitTimePeriods,
      ),
      createChunkerPool: deps.createChunkerPool,
      findDeclaredTestFiles: deps.declaredTestFileFinder,
    };

    // Single shared executor — Coordinator and Recovery dispatch through the
    // same seam. Phase-2 of the worker-pool spec wires WorkerPoolEnrichment-
    // Executor via deps when `ingest.tune.enrichmentExecutor === "worker"`;
    // omitting it preserves the inline default (today's behavior, tests).
    const enrichmentExecutor = deps.enrichmentExecutor ?? new InlineEnrichmentExecutor();
    const recovery =
      providers.length > 0
        ? new EnrichmentRecovery(qdrant, new EnrichmentApplier(qdrant, undefined, providers), {
            executor: enrichmentExecutor,
          })
        : undefined;
    const { codegraphPool } = deps;
    // bd tea-rags-mcp-a2ddb — rewrites `codegraph.symbols.*` for points a run
    // never reaches but whose derived signals moved because the graph around
    // them did. Needs the graph client AND Qdrant AND the provider's own key,
    // which is why it is composed here rather than inside the coordinator.
    // Undefined without a codegraph pool or a deferring provider: the
    // completion tail then skips the step instead of running a stub.
    const deferringProvider = providers.find((p) => p.defersChunkEnrichment);
    const codegraphHeal =
      codegraphPool && deferringProvider
        ? createCodegraphPayloadHealRunner({
            qdrant,
            providerKey: deferringProvider.key,
            // The PHYSICAL collection name the run already resolved — the pool
            // resolves whatever string it is handed literally, so re-resolving
            // (or passing an alias) opens a second, empty shadow database.
            acquireGraphDb: async (physicalCollectionName) =>
              (await codegraphPool.acquireWrite(physicalCollectionName)).graphDb,
          })
        : undefined;
    // bd tea-rags-mcp-dvzdm — the graph store keeps every row version an
    // incremental run deletes; after the run's last graph write, let it
    // reclaim them. Same client, same PHYSICAL name, same condition as the heal:
    // the store decides whether the file is worth rewriting.
    const codegraphCompaction: CodegraphStorageCompactionRunner | undefined =
      codegraphPool && deferringProvider
        ? {
            run: async (physicalCollectionName) =>
              (await codegraphPool.acquireWrite(physicalCollectionName)).graphDb.compactStorage(),
          }
        : undefined;
    const enrichment = new EnrichmentCoordinator(
      qdrant,
      providers,
      recovery,
      enrichmentExecutor,
      deps.indexRunDaemonGuard,
      // kc93: one batch blob reader per run, shared across every chunk batch
      // so the backend (git pack / repository handle) is opened once instead
      // of once-per-batch. The git walk is the only consumer; non-git
      // providers ignore the injected reader. Lazy: nothing opens until the
      // first git blob read. Built by the composition root from GIT_ADAPTER.
      deps.blobReaderFactory,
      codegraphHeal,
      codegraphCompaction,
      deps.config.payloadWriteBarrierBudgetMs,
    );
    // Codegraph DuckDB cleanup for orphan collections during alias cleanup.
    // Wired from the pool's removeCollection (closes any cached handle, then
    // unlinks `<collection>.duckdb` + `.wal`); undefined when codegraph is off.
    const codegraphRemover: PipelineRegistryDeps["codegraphRemover"] = codegraphPool
      ? async (orphanPhysicalCollectionName) => {
          await codegraphPool.removeCollection(orphanPhysicalCollectionName);
        }
      : undefined;
    // Enumerates every on-disk codegraph generation of the base collection — a
    // database OR a cross-pass input spill — so the ancient-orphan sweep can
    // reclaim files whose Qdrant collection is gone. A spill-only generation is
    // the abandoned run that never reached its drain.
    const codegraphLister: PipelineRegistryDeps["codegraphLister"] = codegraphPool
      ? (base) => codegraphPool.listCollectionGenerationNames(base)
      : undefined;
    const registryDeps: PipelineRegistryDeps = {
      registry: deps.collectionRegistry,
      teaRagsVersion: deps.teaRagsVersion,
      codegraphRemover,
      codegraphLister,
      envSnapshot: deps.envSnapshot,
      ...(resolveCollectionForPath ? { resolveCollectionForPath } : {}),
    };
    const indexing = new IndexPipeline(
      qdrant,
      embeddings,
      config,
      enrichment,
      ingestDeps,
      pipelineTuning,
      registryDeps,
    );
    const reindex = new ReindexPipeline(
      qdrant,
      embeddings,
      config,
      enrichment,
      ingestDeps,
      deleteConfig,
      pipelineTuning,
      registryDeps,
    );

    return { enrichment, indexing, reindex, gitTimePeriods, ...(codegraphHeal ? { codegraphHeal } : {}) };
  }
}

/**
 * Validate the `forceEnrichments` selectors against the registered providers.
 *
 * A selector that matches nothing is refused rather than ignored: recomputing
 * a smaller set than the caller intended finishes cleanly and looks exactly
 * like success, so the mistake would only surface as unexplained stale signals
 * much later.
 */
export function validateForceEnrichments(options: IndexOptions, availableProviderKeys: readonly string[]): void {
  const selectors = options.forceEnrichments;
  if (selectors === undefined) return;

  if (selectors.length === 0) {
    throw new InvalidParameterError("forceEnrichments", "at least one provider selector is required");
  }
  if (options.forceReindex) {
    throw new InvalidParameterError(
      "forceEnrichments",
      "cannot be combined with forceReindex — a full reindex already rebuilds the enrichment layer",
    );
  }

  const available = availableProviderKeys.length > 0 ? availableProviderKeys.join(", ") : "(none registered)";
  const { unknown } = selectProviderKeys(availableProviderKeys, selectors);
  if (unknown.length > 0) {
    throw new InvalidParameterError(
      "forceEnrichments",
      `no enrichment provider matches ${unknown.join(", ")}. Available: ${available}`,
    );
  }
}

/**
 * Validate the scoped-force file filters (bd tea-rags-mcp-j4oww).
 *
 * Each one narrows a FORCED re-chunk, so each requires `forceReindex` and is
 * refused beside `forceEnrichments` (a recompute never re-chunks). An empty or
 * malformed filter is refused rather than dropped: dropped, it would widen the
 * run to more than the caller asked for, or select nothing and read as success.
 * `languages` has its own validator below.
 */
export function validateRechunkScope(options: IndexOptions): void {
  const present = (["pathPattern", "testFile", "fileExtensions", "files"] as const).filter(
    (key) => options[key] !== undefined,
  );
  if (present.length === 0) return;

  const named = present.join(", ");
  if (options.forceEnrichments !== undefined) {
    throw new InvalidParameterError(
      present[0],
      `${named} cannot be combined with forceEnrichments — a recompute rewrites payload and never re-chunks`,
    );
  }
  if (!options.forceReindex) {
    throw new InvalidParameterError(
      present[0],
      `${named} only applies to a scoped forceReindex, which re-chunks the selected files in place`,
    );
  }
  if (options.pathPattern?.replace(/^!/, "").trim() === "") {
    throw new InvalidParameterError("pathPattern", "an empty pattern selects nothing");
  }
  if (options.testFile !== undefined && options.testFile !== "only" && options.testFile !== "exclude") {
    throw new InvalidParameterError("testFile", `must be only or exclude, got ${String(options.testFile)}`);
  }
  for (const key of ["fileExtensions", "files"] as const) {
    if (options[key]?.every((entry) => entry.trim().length === 0)) {
      throw new InvalidParameterError(key, "at least one entry is required");
    }
  }
}

/**
 * Validate the `languages` filter: which modes accept it, and what it may name.
 *
 * Refused on a plain incremental run. There the scope is already the changed
 * file set, so a language filter cannot make the run cheaper in any way that
 * matters — it can only hide files the sync existed to catch up on, leaving
 * their payload stale with nothing to show that it happened.
 *
 * An unsupported language is refused rather than passed through: it would
 * select zero points, and a run that touches nothing still finishes cleanly,
 * which reads as success. Validating against the languages this build can
 * CHUNK (not against the ones this index happens to contain) keeps the check
 * synchronous; a supported language that the corpus lacks is caught downstream,
 * where the empty selection is already known.
 */
export function validateLanguages(options: IndexOptions, supportedLanguages: readonly string[]): void {
  const { languages } = options;
  if (languages === undefined) return;

  if (languages.length === 0) {
    throw new InvalidParameterError("languages", "at least one language is required");
  }
  if (!options.forceReindex && options.forceEnrichments === undefined) {
    throw new InvalidParameterError(
      "languages",
      "only applies to a forced run — pass it with forceReindex or forceEnrichments. " +
        "An incremental run is already scoped to the files that changed",
    );
  }

  const { unknown } = selectLanguages(supportedLanguages, languages);
  if (unknown.length > 0) {
    throw new InvalidParameterError(
      "languages",
      `unsupported language: ${unknown.join(", ")}. Supported: ${[...supportedLanguages].sort().join(", ")}`,
    );
  }
}
