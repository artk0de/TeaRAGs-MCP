// src/bootstrap/factory.ts
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { totalmem } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  createDaemonRouting,
  getStorageDir,
  isDaemonPidAlive,
  openDaemonLogFd,
  resolveDaemonClientTarget,
  sweepOrphanedDaemonKeyDirs,
  type CodegraphDaemonPaths,
} from "../core/adapters/duckdb/daemon/index.js";
import { GraphDbClientPool, ResidualVerdictStore } from "../core/adapters/duckdb/index.js";
import type { EmbeddingProvider } from "../core/adapters/embeddings/base.js";
import { EmbeddingEndpointDownVerdictStore } from "../core/adapters/embeddings/endpoint-down-verdicts.js";
import type { OllamaRecoveryWaitEvent } from "../core/adapters/embeddings/ollama.js";
import { createDeclaredTestFileFinder } from "../core/adapters/filesystem/declared-test-files.js";
import {
  collectTestDependencyManifestSources,
  readDeclaredDependencyScopes,
} from "../core/adapters/filesystem/dependency-manifests.js";
import { ProjectConfigDir } from "../core/adapters/filesystem/project-config-dir.js";
import { StatsCache } from "../core/adapters/filesystem/stats-cache.js";
import { readTreeFileText, treePathExists } from "../core/adapters/filesystem/tree-file-text.js";
import { QdrantManager } from "../core/adapters/qdrant/client.js";
import { DaemonLock } from "../core/adapters/qdrant/embedded/daemon-lock.js";
import { resolveQdrantUrl } from "../core/adapters/qdrant/embedded/daemon.js";
import type { EmbeddingModelGuardPort } from "../core/adapters/qdrant/ports.js";
import { createRustcDriverPresenceProbe } from "../core/adapters/rustc-driver/presence-probe.js";
import {
  GitGrepLiteralMatcher,
  gitTrackedEnvNames,
  openGitDocHistory,
  readHeadFileText,
  readLinguistGeneratedPaths,
  reapGitChildProcesses,
  VcsAdapterFactory,
} from "../core/adapters/vcs/index.js";
import {
  BoundaryLinterOps,
  buildFileChunkPoints,
  buildPipelineConfig,
  ChunkerPool,
  CODEGRAPH_LANGUAGE_BY_EXTENSION,
  CollectionFootprintFactory,
  CollectionFootprintPurger,
  collectionHoldsCodegraphData,
  CollectionIndexingLock,
  CollectionRegistry,
  collectSymbols,
  CommitDriftMonitor,
  composeAppOps,
  createApp,
  createComposition,
  createDatabaseMigrationApplier,
  createNamingReviewExtractor,
  createPathCollectionResolver,
  createPipelinePhaseLog,
  createWorkingTreeBasePointStore,
  createWorkingTreeChunkLayer,
  createWorkingTreeChunkStore,
  createWorkingTreeDeltaReader,
  createWorkingTreeDeltaSignalSource,
  createWorkingTreeFileWriter,
  createWorkingTreeGitSignalSource,
  createWorkingTreeGitSignalStore,
  DATABASE_MIGRATIONS_MODULE_URL,
  defaultEnrichmentWorkerMemoryLimitMb,
  DefaultSymbolIdComposer,
  detectLanguage,
  DocDriftQuery,
  enrichmentAlgorithmVersions,
  EnvDriftMonitor,
  ExploreFacade,
  FileScanner,
  fullRegistryPayloadSignalTreeRecompute,
  GraphFacade,
  IndexDriftReporter,
  IndexHistoryAnchorResolver,
  IngestFacade,
  initDebugLogger,
  InMemoryGlobalSymbolTable,
  InMemoryTemporalSymbolCommitBuffer,
  languageIngestIgnoreContribution,
  LanguageVersionDriftMonitor,
  MarkdownDocSectionSplitter,
  NamingLexiconOps,
  nativeLanguageCapabilities,
  ontologyLanguageProfiles,
  OntologyReportOps,
  pipelineLog,
  ProjectCollectionsIndexOps,
  ProjectCollectionsStatusOps,
  projectConfigForEntry,
  ProjectRegistryOps,
  QuarantineStore,
  readPayloadFileCommitCounts,
  readPayloadImportSpecifiers,
  readPayloadRecipes,
  readPayloadSymbolIsTest,
  readPayloadSymbolSignatures,
  RecipeMissStore,
  RecipeOps,
  registerAllTools,
  RequestScopedFileFactsReader,
  RESIDUAL_MODELS,
  ResidualResolutionOps,
  resolveCollection,
  resolveDomainEnvCodeDefaults,
  ReviewChangesOps,
  ReviewFacade,
  scheduleWorkingTreeBasePointSweep,
  scheduleWorkingTreeChunkSweep,
  scheduleWorkingTreeGitSignalSweep,
  scheduleWorkingTreeGraphSweep,
  SchemaBuilder,
  SchemaDriftMonitor,
  ShardedSnapshotManager,
  SkippedFileStore,
  StaticPayloadBuilder,
  StatsContractDriftMonitor,
  TracePathOps,
  TrajectoryVersionDriftMonitor,
  unmatchedRecipePathsIn,
  WorkerPoolEnrichmentExecutor,
  WORKING_TREE_GRAPH_BUILD_TIMEOUT_MS,
  WorkingTreeChangeClock,
  WorkingTreeContentHashes,
  WorkingTreeDeltaWarmer,
  WorkingTreeDenseVectorSource,
  workingTreeDocTargetTree,
  WorkingTreeGraphCache,
  WorkingTreeGraphProcessBuilder,
  WorkingTreeOverlay,
  WorkingTreeTouchedBasePoints,
  WorkingTreeWatcher,
  WorktreeOps,
  WorktreeProvisioner,
  type App,
  type CodegraphDeps,
  type CodegraphWorkerConfig,
  type CollectionEntry,
  type GraphFacadeDeps,
  type HealthProbes,
  type ReviewChangesOpsDeps,
  type TemporalCochangeConfig,
  type WorkingTreeGitSignalConfig,
  type WorkingTreeGraphCodegraphRuntime,
} from "../core/api/index.js";
import { CODEGRAPH_SYMBOLS_PROVIDER_KEY } from "../core/contracts/codegraph-payload.js";
import type { BoundaryPolicyLookup } from "../core/contracts/types/boundary-policy.js";
import type {
  ContainerAncestorResolver,
  SymbolChunkResolver,
  SymbolVisibilityResolver,
} from "../core/contracts/types/codegraph.js";
import type { PhysicalCollectionName } from "../core/contracts/types/collection-identity.js";
import type { EmbeddingConfig } from "../core/contracts/types/config.js";
import type { DocSectionSplitter } from "../core/contracts/types/doc-section-splitter.js";
import type { EmbeddingStampHealthReader } from "../core/contracts/types/embedding-stamp-health.js";
import type { IndexRunDaemonGuard } from "../core/contracts/types/enrichment-executor.js";
import type {
  DeclaredDependencyScopes,
  LanguageFactoryDescriptor,
  RustCallSiteSourceConfig,
} from "../core/contracts/types/language.js";
import type { DocDriftIgnoreLookup } from "../core/contracts/types/project-config.js";
import type { WorkerEnrichmentDescriptor } from "../core/contracts/types/provider.js";
import { registryEntryAddressOf } from "../core/contracts/types/registry.js";
import type { PayloadKeyOwner } from "../core/contracts/types/trajectory.js";
import type { WorkingTree } from "../core/contracts/types/working-tree.js";
import { setDebug } from "../core/primitives/diagnostics/index.js";
import { installFileClassificationSettings } from "../core/primitives/paths/index.js";
import { loadPromptsConfig, registerAllPrompts, type PromptsConfig } from "../mcp/prompts/index.js";
import {
  AGENT_CONTEXT_CORE,
  registerAllResources,
  serverInstructions,
  type ServerInstructionsMode,
} from "../mcp/resources/index.js";
import { buildMcpAutoUpdateTrigger } from "./auto-update/mcp-hint.js";
import { readBoundaryDraftPolicy, readBoundaryPolicy } from "./boundary-policy-lookup.js";
import { hydrateCodegraphSymbolTable } from "./codegraph-symbol-table-hydration.js";
import { readCollectionDeclarations, readDeclaredCollections, readProjectTerms } from "./collection-declarations.js";
import {
  applyEmbeddedDeleteTuning,
  buildAppConfig,
  buildPinnedRegistryEnvSnapshot,
  buildRunningIndexEnvSnapshot,
  checkExternalQdrantVersion,
  getConfigDump,
  getZodConfig,
  parseAppConfigZod,
  reconcileStrictMode,
  reconcileTurbo,
  reportTurboMigration,
  resolveRegistryEnvCodeDefaults,
  type AppConfig,
  type TurboMigrationListener,
} from "./config/index.js";
import { buildEffectiveIndexEnvSnapshot, disabledTrajectoryFamiliesResolver } from "./effective-index-env-snapshot.js";
import { buildEmbeddingBinding } from "./embedding-binding.js";
import { resolveEmbeddingProviderChoice } from "./embedding-provider-choice.js";
import {
  listRegisteredLlamaServerManagedModels,
  startRegisteredLlamaServerPools,
} from "./llama-server-managed-models.js";
import { embeddingPathsOf, processLlamaServerPoolRuntime } from "./llama-server-pool-runtime.js";
import { ProjectIngestFactory } from "./project-ingest-factory.js";
import {
  embeddingIdentityOf,
  RegistryCollectionEmbeddingsResolver,
  type PreparedCollectionEmbeddingBinding,
} from "./registry-collection-embeddings-resolver.js";
import { createWorkingTreeCollectionRoute } from "./working-tree-collection-route.js";

/**
 * TurboQuant migration progress poll cap. Bounded so a long background optimizer
 * pass never blocks the index run: 20 polls × 250 ms ≈ a 5 s ceiling, after which
 * the migration is reported as continuing in the background and indexing proceeds.
 */
const TURBO_MIGRATION_MAX_POLLS = 20;
const TURBO_MIGRATION_POLL_INTERVAL_MS = 250;

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf-8")) as {
  name: string;
  version: string;
};

export { pkg };

/**
 * Absolute compiled-JS path the codegraph enrichment worker dynamic-imports
 * in-thread. Resolved relative to the compiled bootstrap module
 * (`build/bootstrap/`) so both the npm-linked global install and the local dev
 * path work — the SAME idiom as the enrichment `worker.js` path below.
 * This is the `WorkerEnrichmentDescriptor.providerModulePath` value: the worker
 * loads the module by this path, then calls the named factory export to rebuild
 * the provider off-thread (`.claude/rules/domains-language.md` §2 — inject a
 * path, never an instance).
 *
 * Git runs INLINE (no descriptor, no module path needed here) — it uses the
 * InlineEnrichmentExecutor in-process on the composition-root instance.
 */
const CODEGRAPH_PROVIDER_MODULE_PATH = join(__dirname, "../core/domains/trajectory/codegraph/factory.js");
/**
 * Compiled bootstrap-owned pool factory (bd tea-rags-mcp-89k7k.35, S15): the
 * module whose `createCodegraphWorkerPool` builds the worker-side pool, reached
 * by module path from the codegraph runtime (`poolFactoryModulePath`) — the
 * enrichment worker and the tree-graph build child resolve it in-thread.
 */
const CODEGRAPH_WORKER_POOL_FACTORY_MODULE_PATH = join(__dirname, "./codegraph-worker-pool-factory.js");
/**
 * Compiled `domains/language` barrel the codegraph worker-factory imports
 * in-thread to rebuild the `LanguageFactory` (walker + resolver capabilities).
 * Mirrors the chunker pool's `LANGUAGE_MODULE_PATH`.
 */
const LANGUAGE_MODULE_PATH = join(__dirname, "../core/domains/language/index.js");

export interface AppContext {
  app: App;
  /** CLI-only worktree maintenance facade — wired here, off the App/MCP contract. */
  worktreeOps: WorktreeOps;
  /** CLI-only residual resolution on the current generation (`resolve-codegraph-residual`). */
  resolveCodegraphResidual: IngestFacade["resolveCodegraphResidual"];
  /** CLI-only residual calibration over the static site sample (`resolve-codegraph-residual --calibrate`). */
  calibrateCodegraphResidual: IngestFacade["calibrateCodegraphResidual"];
  /**
   * CLI-only: the project's admitted files under its main facade — the walk an
   * index run of the project makes (`collections suggest`, bd tea-rags-mcp-ghdvs.3).
   */
  scanProject: (path: string) => ReturnType<IngestFacade["scanProject"]>;
  /** CLI-only: the files an index run of the project would record in the graph, and it lacks (`boundaries check`). */
  listFilesMissingFromGraph: (
    path: string,
    collectionName: string,
    recordedPaths: ReadonlySet<string>,
  ) => ReturnType<IngestFacade["listFilesMissingFromStore"]>;
  /** CLI-only: which of the given languages have a graph an older build walked (`boundaries check`). */
  findOutdatedGraphLanguages: LanguageVersionDriftMonitor["findOutdatedGraphLanguages"];
  /** CLI-only: graph reads of `tea-rags boundaries`, off the App/MCP contract. Absent when codegraph is off. */
  boundaryGraph?: Pick<
    GraphFacade,
    | "countBoundaryPermissionUses"
    | "listProductionLanguages"
    | "listLayerOwnedLanguages"
    | "listChangedCodeFiles"
    | "listLayerFilesMissingFromGraph"
  >;
  schemaBuilder: SchemaBuilder;
  healthProbes?: HealthProbes;
  /**
   * The registry entry whose index a request addressed by `path` alone is
   * served from — `App#resolveBaseIndexEntry` over the live (watched) registry.
   * Backs the ambient-cwd addressing of read tools (bd tea-rags-mcp-d0z7b.8).
   */
  resolveIndexEntry: (path: string) => CollectionEntry | null;
  embeddedRelease?: () => void;
  /**
   * Graceful shutdown: terminate embedding provider + release embedded Qdrant,
   * synchronously on the first call. The promise settles once the working-tree
   * stores' pending writes have landed — await it before exiting.
   */
  cleanup?: () => Promise<void>;
}

interface InfraContext {
  qdrant: QdrantManager;
  embeddings: EmbeddingProvider;
  modelGuard: EmbeddingModelGuardPort;
  /**
   * The embedding config the process provider was built from, captured before
   * the adaptive batch-size adjustment wrote into it — the identity a project
   * whose registry env resolves to the same config shares the provider under.
   */
  embeddingConfig: EmbeddingConfig;
  /** Builds another provider + guard the way the process one was built. */
  buildEmbeddingBinding: (config: EmbeddingConfig) => PreparedCollectionEmbeddingBinding;
  embeddedRelease?: () => void;
}

interface CompositionContext {
  registry: Awaited<ReturnType<typeof createComposition>>["registry"];
  reranker: Awaited<ReturnType<typeof createComposition>>["reranker"];
  allPayloadSignalDescriptors: Awaited<ReturnType<typeof createComposition>>["allPayloadSignalDescriptors"];
  allStatsAccumulators: Awaited<ReturnType<typeof createComposition>>["allStatsAccumulators"];
  signalFloors: Awaited<ReturnType<typeof createComposition>>["signalFloors"];
  languageCodeVersions: Awaited<ReturnType<typeof createComposition>>["languageCodeVersions"];
  languageChunkSetBumpScopes: Awaited<ReturnType<typeof createComposition>>["languageChunkSetBumpScopes"];
  namingConventions: Awaited<ReturnType<typeof createComposition>>["namingConventions"];
  /** The composition's language factory — the naming review walks changed files with it. */
  languageFactory: Awaited<ReturnType<typeof createComposition>>["languageFactory"];
  schemaBuilder: SchemaBuilder;
}

async function resolveInfrastructure(
  config: AppConfig,
  zodConfig: ReturnType<typeof getZodConfig>,
  onTurboMigration?: TurboMigrationListener,
  onEmbeddingRecoveryWait?: (event: OllamaRecoveryWaitEvent) => void,
  eagerManagedPoolStart = false,
): Promise<InfraContext> {
  const resolution = await resolveQdrantUrl(config.qdrantUrl, config.paths.appData, zodConfig.qdrantTune.lowMemory);
  if (resolution.mode === "external") {
    await checkExternalQdrantVersion(resolution.url, config.qdrantApiKey);
  }
  const reconnect = resolution.mode === "embedded" ? resolution.reconnect : undefined;
  const daemon =
    resolution.mode === "embedded"
      ? {
          startupPhase: resolution.startupPhase,
          pid: resolution.pid,
          storagePath: resolution.storagePath,
        }
      : undefined;
  const qdrant = new QdrantManager(resolution.url, config.qdrantApiKey, reconnect, daemon, {
    writeBarrierBudgetMs: zodConfig.qdrantTune.writeBarrierBudgetMs,
  });
  const embeddedRelease = resolution.mode === "embedded" ? resolution.release : undefined;

  // Initialize debug logger with DI paths before any pipeline work
  initDebugLogger({
    logsDir: config.paths.logs,
    getConfigDump: () => {
      const { deprecations: _, ...configSections } = zodConfig;
      return getConfigDump(configSections);
    },
    getConcurrency: () => ({
      pipelineConcurrency: zodConfig.ingest.tune.pipelineConcurrency,
      // Config passes it raw; the pipeline owns the default (umixb).
      chunkerPoolSize: zodConfig.ingest.tune.chunkerPoolSize ?? resolveDomainEnvCodeDefaults().chunkerPoolSize,
      gitChunkConcurrency: zodConfig.trajectoryGit.chunkConcurrency,
    }),
  });

  const embeddingConfig = structuredClone(zodConfig.embedding);
  const buildBinding = (
    embedding: EmbeddingConfig,
    deferManagedPoolStart = !eagerManagedPoolStart,
  ): PreparedCollectionEmbeddingBinding =>
    buildEmbeddingBinding(embedding, {
      qdrant,
      // One process-wide pool dispatcher behind every provider (bd tea-rags-mcp-lfs8e.8).
      paths: embeddingPathsOf(config, embedding, processLlamaServerPoolRuntime()),
      onRecoveryWait: onEmbeddingRecoveryWait,
      deferManagedPoolStart,
    });
  // Provider auto-detect, once per process. The decision feeds the provider
  // only: `zodConfig.embedding` stays as configured, because the registry env
  // snapshot is built from it and an auto-detected provider must never be pinned.
  const chosenEmbedding = await resolveEmbeddingProviderChoice(zodConfig.embedding, {
    fetch: async (input, init) => fetch(input, init),
  });
  // The ambient model is never started eagerly, not even by the MCP server: it
  // provisions on its first embed. The server starts only the managed pools
  // registered projects resolve to (owner decision 2026-12-15, lfs8e.8).
  const {
    binding: { embeddings, modelGuard },
    ready,
  } = buildBinding(chosenEmbedding, true);
  await ready;
  const managedPools = embeddingPathsOf(config, chosenEmbedding, processLlamaServerPoolRuntime()).llamaServerDispatcher;
  if (eagerManagedPoolStart && managedPools) {
    void startRegisteredLlamaServerPools({
      managedModels: async () => listRegisteredLlamaServerManagedModels(config.paths.appData),
      dispatcher: managedPools,
    });
  }

  // If user didn't explicitly set batch size, use GPU-calibrated recommendation
  if (
    !zodConfig.flags.userSetBatchSize &&
    "recommendedBatchSize" in embeddings &&
    typeof embeddings.recommendedBatchSize === "number"
  ) {
    zodConfig.embedding.tune.batchSize = embeddings.recommendedBatchSize;
  }

  Object.assign(
    zodConfig.qdrantTune,
    applyEmbeddedDeleteTuning(zodConfig.qdrantTune, resolution.mode, {
      deleteBatchSize: zodConfig.flags.userSetDeleteBatchSize,
      deleteConcurrency: zodConfig.flags.userSetDeleteConcurrency,
    }),
  );

  // Reconcile existing collections to TurboQuant (idempotent, no reindex). A
  // reconcile failure must never crash startup — log and continue. When the
  // reconcile actually migrates a collection AND a progress listener is wired
  // (the CLI index worker), poll the optimizer pass and surface a one-time
  // "Migrating to TurboQuant" progress phase. The poll is capped, so a long
  // optimizer pass never blocks the run — search works on the float vectors
  // meanwhile. No listener (MCP server startup) → fire-and-forget as before.
  if (zodConfig.qdrantTune.turboQuant) {
    try {
      const migrated = await reconcileTurbo(qdrant);
      if (migrated.length > 0 && onTurboMigration) {
        await reportTurboMigration(qdrant, migrated, onTurboMigration, {
          maxPolls: TURBO_MIGRATION_MAX_POLLS,
          intervalMs: TURBO_MIGRATION_POLL_INTERVAL_MS,
        });
      }
    } catch (err) {
      process.stderr.write(`[tea-rags] TurboQuant reconcile failed: ${(err as Error).message}\n`);
    }
  }

  // Reconcile existing collections to the strict-mode guardrails (OOM guard +
  // search batch cap). Skipped when both fields are unset. Same log-and-continue
  // policy as TurboQuant — a reconcile failure must never crash startup.
  const strictDesired = {
    maxResidentMemoryPercent: zodConfig.qdrantTune.maxResidentMemoryPercent,
    searchMaxBatchsize: zodConfig.qdrantTune.searchMaxBatchsize,
  };
  if (strictDesired.maxResidentMemoryPercent !== undefined || strictDesired.searchMaxBatchsize !== undefined) {
    try {
      await reconcileStrictMode(qdrant, strictDesired);
    } catch (err) {
      process.stderr.write(`[tea-rags] strict-mode reconcile failed: ${(err as Error).message}\n`);
    }
  }

  return { qdrant, embeddings, modelGuard, embeddingConfig, buildEmbeddingBinding: buildBinding, embeddedRelease };
}

/**
 * The git config the working tree's on-demand git signals compute with — the
 * knobs ingest's git trajectory reads from the same parsed config, so a block
 * computed under it is the one an index run under it writes.
 */
function workingTreeGitSignalConfigOf(zodConfig: ReturnType<typeof getZodConfig>): WorkingTreeGitSignalConfig {
  const { trajectoryGit } = zodConfig;
  return {
    vcsAdapter: zodConfig.vcs.adapter,
    timeoutMs: trajectoryGit.logTimeoutMs,
    file: { maxAgeMonths: trajectoryGit.logMaxAgeMonths },
    chunk: {
      maxAgeMonths: trajectoryGit.chunkMaxAgeMonths,
      timeoutMs: trajectoryGit.chunkTimeoutMs,
      maxFileLines: trajectoryGit.chunkMaxFileLines,
      concurrency: trajectoryGit.chunkConcurrency,
    },
    // Only the non-default anchor is carried: a `now` config stays the shape
    // (and the record fingerprint) it had before the anchor existed.
    ...(trajectoryGit.anchor === "head" ? { anchor: "head" as const } : {}),
  };
}

async function wireComposition(
  zodConfig: ReturnType<typeof getZodConfig>,
  codegraph?: CodegraphDeps,
): Promise<CompositionContext> {
  // Thread git provider config into composition so the registry surfaces a
  // fully-configured GitEnrichmentProvider via getAllEnrichmentProviders().
  // IngestFacade no longer constructs git inline — single source of truth is
  // the registry.
  // Git enrichment DISPATCH runs INLINE (no workerDescriptor) — WorkerPoolEnrichmentExecutor
  // detects the missing descriptor and falls through to InlineEnrichmentExecutor,
  // which calls provider.buildFileSignals/buildChunkSignals directly in-process on
  // the single composition-root instance. Blame cache reuse is automatic (same
  // instance), postMessage serialization overhead is zero.
  //
  // Live evidence (taxdome reindex): collection-affinity pinned git to 1 worker,
  // removing 4-way parallelism and making chunk enrichment ~4x SLOWER. Per-batch
  // cost is dominated by walkCommits (git log + cat-file + structuredPatch), not
  // blame — blame reuse gave no per-apply speedup while worker-pool dispatch
  // overhead (postMessage chunkMap/results per batch) was measurable. Inline
  // dispatch is origin/main behavior and is the correct path.
  //
  // The two main-thread hazards inside that inline dispatch are OFF-loaded by the
  // provider itself, not by this executor choice: the chunk-churn WALK runs in a
  // dedicated worker thread (iqpuu), and the FILE-phase SYNC es-git blame — the
  // cold-reindex event-loop stall — fans out across GitEnrichmentProvider's own
  // BlameWorkerPool for shallow files while deep blames stay on main's async CLI
  // (bd tea-rags-mcp-dog1v).
  const {
    registry,
    reranker,
    allPayloadSignalDescriptors,
    allStatsAccumulators,
    signalFloors,
    languageCodeVersions,
    languageChunkSetBumpScopes,
    namingConventions,
    languageFactory,
  } = await createComposition({
    // w2dlu T6: the provider builds its per-root VcsGitAdapter from this kind.
    // The symbol-commit buffer rides the codegraph deps (minted once in
    // wireCodegraph, bd tea-rags-mcp-3gz4f) — the same instance the temporal
    // completion hook drains.
    git: {
      config: { ...zodConfig.trajectoryGit, vcsAdapter: zodConfig.vcs.adapter },
      temporalSymbolCommits: codegraph?.temporalSymbolCommits,
    },
    codegraph,
  });
  const schemaBuilder = new SchemaBuilder(reranker);
  return {
    registry,
    reranker,
    allPayloadSignalDescriptors,
    allStatsAccumulators,
    signalFloors,
    languageCodeVersions,
    languageChunkSetBumpScopes,
    namingConventions,
    languageFactory,
    schemaBuilder,
  };
}

interface CodegraphContext {
  deps: CodegraphDeps;
  graphFacade: GraphFacade;
  pool: GraphDbClientPool;
  /** Keep-alive guard handed to the EnrichmentCoordinator (daemon stays up across the run). */
  indexRunDaemonGuard: IndexRunDaemonGuard;
  /**
   * What the working-tree graph cache builds against (bd tea-rags-mcp-xi2r9,
   * WTO-7): this pool for the base snapshot, and the provider config the
   * enrichment worker gets — the tree build runs the same provider.
   */
  workingTreeGraphRuntime: WorkingTreeGraphCodegraphRuntime;
}

const codegraphDaemonLock = new DaemonLock();

/**
 * One host probe for every read that reports the rustc driver status — status,
 * prime and the graph lower-bound notices (bd tea-rags-mcp-hjbow.9). Lazy: the
 * driver crate is hashed on the first probe, not at startup.
 */
const rustcDriverPresence = createRustcDriverPresenceProbe();

/** Cheap pid-liveness probe over the daemon's pid file (no Qdrant coupling). */
function isCodegraphDaemonAlive(paths: CodegraphDaemonPaths): boolean {
  if (!existsSync(paths.pidFile)) return false;
  let pid: number;
  try {
    pid = parseInt(readFileSync(paths.pidFile, "utf-8").trim(), 10);
  } catch {
    return false;
  }
  // EPERM (a sandboxed client) still means the daemon runs — never spawn a twin (bd tea-rags-mcp-hdl65).
  return Number.isSafeInteger(pid) && pid > 0 && isDaemonPidAlive(pid);
}

/** What a spawner hands the codegraph daemon process, resolved from ITS config. */
export interface CodegraphDaemonSpawnSettings {
  /** Root directory for per-collection DuckDB files. */
  rootDir: string;
  /** Lifecycle storage dir (socket / pid / refs / lock). */
  storageDir: string;
  resources: {
    memoryLimit?: string;
    /** Adaptive-governor ceiling (bd tea-rags-mcp-1ruih) — daemon-only. */
    memoryLimitMax?: string;
    threads?: number;
  };
  /**
   * The spawner's resolved `core.debug` (bd tea-rags-mcp-gnig6). Written for
   * both values, so a `TEA_RAGS_CODEGRAPH_DAEMON_DEBUG` inherited from the
   * spawner's own environment never outvotes the config; the daemon does not
   * read raw `DEBUG`.
   */
  debug: boolean;
}

/**
 * The env the codegraph daemon is spawned with: the spawner's own environment
 * plus the `TEA_RAGS_CODEGRAPH_DAEMON_*` settings `daemonRuntimeOptionsFromEnv`
 * reads back on the daemon side.
 */
export function buildCodegraphDaemonSpawnEnv(
  settings: CodegraphDaemonSpawnSettings,
  inheritedEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const { resources } = settings;
  return {
    ...inheritedEnv,
    TEA_RAGS_CODEGRAPH_DAEMON_ROOT: settings.rootDir,
    TEA_RAGS_CODEGRAPH_DAEMON_DIR: settings.storageDir,
    // The daemon creates graph DBs in its own process and `adapters` may
    // not import the maintenance domain, so the DDL module travels as a
    // URL it imports in-process.
    TEA_RAGS_CODEGRAPH_DAEMON_MIGRATIONS: DATABASE_MIGRATIONS_MODULE_URL,
    TEA_RAGS_CODEGRAPH_DAEMON_DEBUG: settings.debug ? "1" : "0",
    ...(resources.memoryLimit ? { TEA_RAGS_CODEGRAPH_DAEMON_MEMORY: resources.memoryLimit } : {}),
    ...(resources.memoryLimitMax ? { TEA_RAGS_CODEGRAPH_DAEMON_MEMORY_MAX: resources.memoryLimitMax } : {}),
    ...(resources.threads !== undefined ? { TEA_RAGS_CODEGRAPH_DAEMON_THREADS: String(resources.threads) } : {}),
  };
}

/**
 * Lazily spawn the codegraph daemon process when it is not already alive. The
 * spawn is single-flighted across processes via `DaemonLock` on the lock file —
 * mirrors the Qdrant embedded-daemon cold-spawn guard. The lock is held past the `spawn` call until
 * the child is observable (bd tea-rags-mcp-imgjx, `holdSpawnLockUntilObservable`),
 * and the daemon itself refuses to run as a second owner of its key directory. The daemon binary is the
 * built `entry.js` next to this module; resolved via `import.meta.url` so it
 * works identically under `src/` (ts-node) and `build/` (shipped JS).
 *
 * The daemon is the default (only) write path — there is no in-process RW
 * fallback. A spawn failure here is swallowed, but the subsequent
 * `DaemonGraphDbClient.init()` then surfaces the connect failure loudly after
 * its bounded retry window expires, rather than silently degrading.
 *
 * Refcounting is intentionally NOT done here. The daemon's per-connection
 * refcount is owned SOLELY by `entry.ts` (connect = +1, socket close = -1), so
 * `refs` equals the number of live `(collection, process)` sockets. The pool
 * caches one socket per collection and closes them in `closeAll`, so when a
 * client process exits or shuts down its pool the sockets close, `refs` decays
 * to 0, and the idle watcher releases the RW lock. A per-process bump here
 * would double-count (the connections already counted) and pin `refs` above 0
 * forever — the exact bug that kept the daemon holding the lock.
 */
function ensureCodegraphDaemon(paths: CodegraphDaemonPaths, settings: CodegraphDaemonSpawnSettings): void {
  if (isCodegraphDaemonAlive(paths)) return;
  // The per-build key directory may not exist on a cold build — and the spawn
  // lock lives INSIDE it (bd tea-rags-mcp-42hno).
  mkdirSync(paths.buildDir, { recursive: true });
  const lock = codegraphDaemonLock.acquire(paths.lockFile);
  if (!lock) return; // another process is spawning; it will own the daemon
  let child: ChildProcess | undefined;
  try {
    if (isCodegraphDaemonAlive(paths)) return;
    // Build-keyed spawn hygiene (bd tea-rags-mcp-42hno): key directories of
    // builds whose daemon pid is dead are removed before a fresh spawn, so
    // builds that come and go (npm link flips, rebuilds) do not litter the
    // storage dir with stale sockets and pid files. A dir whose spawn lock is
    // held by a concurrent spawner is skipped by the sweep itself.
    sweepOrphanedDaemonKeyDirs(paths.storageDir);
    const entryUrl = new URL("../core/adapters/duckdb/daemon/entry.js", import.meta.url);
    const entryPath = fileURLToPath(entryUrl);
    // The daemon is detached, so its output has nowhere to go unless it is
    // given a file. With it discarded, a daemon that dies during startup is
    // indistinguishable from one that was never spawned — both reach the caller
    // as ENOENT on a socket that never appeared, with no cause recorded
    // anywhere. The fd is the child's stdout AND stderr; the parent closes its
    // own copy once the child owns it.
    const logFd = openDaemonLogFd(paths);
    try {
      child = spawn(process.execPath, [entryPath], {
        detached: true,
        stdio: ["ignore", logFd, logFd],
        env: buildCodegraphDaemonSpawnEnv(settings),
      });
      child.unref();
    } finally {
      closeSync(logFd);
    }
  } catch {
    /* best-effort: fall back to in-process write path */
  } finally {
    // A child that exists keeps the spawn lock until it is observable (bd
    // tea-rags-mcp-imgjx); no child (spawn threw, or produced no pid) has
    // nothing to wait for.
    if (child?.pid === undefined) codegraphDaemonLock.release(lock.fd);
    else holdSpawnLockUntilObservable(paths, lock.fd, child);
  }
}

/** Upper bound on how long a spawner holds the spawn lock for its child's startup. */
export const CODEGRAPH_DAEMON_SPAWN_OBSERVE_TIMEOUT_MS = 10_000;
const CODEGRAPH_DAEMON_SPAWN_OBSERVE_POLL_MS = 25;

/**
 * Keep the spawn lock until the just-spawned daemon is observable — its pid
 * file names a live pid — or the child exits, bounded by
 * `CODEGRAPH_DAEMON_SPAWN_OBSERVE_TIMEOUT_MS` (bd tea-rags-mcp-imgjx).
 *
 * Releasing right after `spawn` left a window of a whole daemon startup in
 * which the pid file did not exist yet: a second ensure in this process (the
 * index run's keep-alive guard, the pool's respawn hook, a second pool) or in
 * another one passed the alive check and spawned a twin. While the lock is held
 * every other ensure takes its "another spawner owns it" branch — the lock file
 * names this live process, so no other process treats it as abandoned. The
 * wait is asynchronous and `unref`'d: callers are never blocked (their daemon
 * client's bounded connect retry absorbs the startup) and a process exiting
 * mid-wait leaves a lock whose dead pid the next spawner reclaims.
 */
function holdSpawnLockUntilObservable(paths: CodegraphDaemonPaths, lockFd: number, child: ChildProcess): void {
  const deadline = Date.now() + CODEGRAPH_DAEMON_SPAWN_OBSERVE_TIMEOUT_MS;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    clearInterval(poll);
    child.off("exit", release);
    codegraphDaemonLock.release(lockFd);
  };
  const poll = setInterval(() => {
    if (isCodegraphDaemonAlive(paths) || Date.now() >= deadline) release();
  }, CODEGRAPH_DAEMON_SPAWN_OBSERVE_POLL_MS);
  poll.unref();
  child.once("exit", release);
}

/**
 * Keep-alive guard for one index run. The daemon idle-shuts-down after 30s,
 * but a force-reindex's chunk-write phase can exceed that with no daemon
 * socket held — so the daemon dies before worker enrichment connects, and the
 * worker (connect-only, no spawn) cannot revive it. `begin` ensures the daemon
 * is alive and holds ONE real socket (refs ≥ 1 suppresses idle shutdown) for
 * the whole run; the release closes it so normal idle lifecycle resumes.
 * begin never rejects — a failed keep-alive returns a no-op release and logs,
 * so it never blocks indexing.
 *
 * Ordering (bd tea-rags-mcp-39xca.4). `begin` is the first thing an index run
 * points at the daemon, so it runs `verifyDaemonBuild` — the respawn-capable
 * build + capability handshake — BEFORE holding the keep-alive socket.
 * Worker-thread pools have no respawn hook and refuse a daemon lacking a
 * required op, so the replacement has to land before the first worker
 * connects. The keep-alive socket itself skips the handshake: it only holds a
 * ref.
 *
 * Bounded (bd tea-rags-mcp-f924y). The handshake is a daemon call with no
 * timeout of its own, and the run's completion awaits this release in its
 * `finally` — which the CLI worker awaits before it exits. A daemon that
 * accepts the connection and never answers therefore kept the worker alive
 * forever, heartbeating its indexing lock. Past `beginTimeoutMs` the run gets a
 * no-op release; an acquisition that finishes later closes its own socket so it
 * never becomes a ref nobody releases.
 */
export function createIndexRunDaemonGuard(deps: {
  /** Spawn the daemon if it is not alive (single-flighted). */
  ensure: () => void;
  /** The daemon socket the keep-alive connects to. */
  socketPath: string;
  /** Respawn-capable handshake for the run's collection — the main-thread pool's `acquireWrite`. */
  verifyDaemonBuild: (physicalCollectionName: PhysicalCollectionName) => Promise<unknown>;
  /** Upper bound on `begin`; defaults to `INDEX_RUN_DAEMON_GUARD_BEGIN_TIMEOUT_MS`. */
  beginTimeoutMs?: number;
}): IndexRunDaemonGuard {
  const timeoutMs = deps.beginTimeoutMs ?? INDEX_RUN_DAEMON_GUARD_BEGIN_TIMEOUT_MS;
  const noopRelease = async (): Promise<void> => {};

  const acquireKeepAlive = async (physicalCollectionName: PhysicalCollectionName): Promise<DaemonKeepAliveSocket> => {
    deps.ensure();
    await deps.verifyDaemonBuild(physicalCollectionName);
    const { DaemonGraphDbClient } = await import("../core/adapters/duckdb/daemon/index.js");
    const client = new DaemonGraphDbClient(deps.socketPath, physicalCollectionName);
    await client.init(); // bounded 5s connect retry absorbs the spawn race
    return client;
  };

  return {
    begin: async (physicalCollectionName: PhysicalCollectionName) => {
      const acquisition = acquireKeepAlive(physicalCollectionName);
      let timer: NodeJS.Timeout | undefined;
      const expired = new Promise<"expired">((resolve) => {
        timer = setTimeout(() => {
          resolve("expired");
        }, timeoutMs);
        timer.unref();
      });
      try {
        const outcome = await Promise.race([acquisition, expired]);
        if (outcome === "expired") {
          process.stderr.write(
            `[tea-rags] codegraph daemon keep-alive for ${physicalCollectionName} timed out after ${timeoutMs}ms — ` +
              "the run continues without it\n",
          );
          void acquisition.then(closeKeepAliveSocket, () => undefined);
          return noopRelease;
        }
        return async () => closeKeepAliveSocket(outcome);
      } catch (err) {
        process.stderr.write(
          `[tea-rags] codegraph daemon keep-alive failed for ${physicalCollectionName}: ${(err as Error).message}\n`,
        );
        return noopRelease;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * Ceiling on `IndexRunDaemonGuard#begin`. Generous on purpose: the handshake it
 * waits on opens and migrates the collection daemon-side. What it rules out is
 * the unbounded wait, not a slow one.
 */
export const INDEX_RUN_DAEMON_GUARD_BEGIN_TIMEOUT_MS = 120_000;

/** The one thing the keep-alive does with its client once connected: close it. */
interface DaemonKeepAliveSocket {
  close: () => Promise<void>;
}

async function closeKeepAliveSocket(socket: DaemonKeepAliveSocket): Promise<void> {
  try {
    await socket.close();
  } catch {
    /* close-of-already-closed is a no-op; never mask the run outcome */
  }
}

export function wireCodegraph(
  config: AppConfig,
  zodConfig: ReturnType<typeof getZodConfig>,
  collectionRegistry: CollectionRegistry,
  /**
   * Expand a Qdrant alias to its active versioned collection for the codegraph
   * read path (GraphFacade) — the DuckDB files are versioned but the project
   * addresses the stable alias. Wired to `qdrant.aliases.resolveActive` by
   * `createAppContext`. Optional: the wireCodegraph unit test omits it (reads
   * then address by literal collection, no alias indirection needed).
   */
  resolveActiveCollection?: (collectionName: string) => Promise<PhysicalCollectionName>,
  /**
   * The module specifiers files declare, read from the index payload — silent
   * coupling's view of an import the codegraph has no edge for (bd
   * tea-rags-mcp-rbnkp). Wired to `readPayloadImportSpecifiers` over the app's
   * Qdrant by `createAppContext`; optional for the same reason as above.
   */
  readImportSpecifiers?: GraphFacadeDeps["readImportSpecifiers"],
  /**
   * Every file's `git.file.commitCount` from the index payload — the
   * main-sequence detector's volatility gate on the zone of pain (bd
   * tea-rags-mcp-r8hme.14). Wired to `readPayloadFileCommitCounts` over the
   * app's Qdrant by `createAppContext`; optional for the same reason as above.
   */
  readFileCommitCounts?: GraphFacadeDeps["readFileCommitCounts"],
  /**
   * The `workingTree` marker source for the graph tools (bd
   * tea-rags-mcp-xi2r9). Built by `createAppContext`; optional for the same
   * reason as above.
   */
  workingTreeOverlay?: GraphFacadeDeps["workingTreeOverlay"],
  /**
   * Whether an addressed index exists — the graph tools refuse a missing one
   * with the typed not-found error (live round-3 D3). Wired to
   * `qdrant.collectionExists` by `createAppContext`; optional for the same
   * reason as above.
   */
  indexExists?: GraphFacadeDeps["indexExists"],
  /**
   * Every file's git maintenance readings from the index payload — the
   * architecture report ranks violations by the maintenance cost of the files
   * carrying them (bd tea-rags-mcp-r8hme.20). Wired to
   * `readPayloadFileMaintenanceSignals` over the app's Qdrant by
   * `createAppContext`; optional for the same reason as above.
   */
  readFileMaintenanceSignals?: GraphFacadeDeps["readFileMaintenanceSignals"],
  /**
   * Every indexed file's module specifiers (and whether it is a test) from the index payload — the
   * architecture report derives test support from them (bd
   * tea-rags-mcp-89k7k.35.3). Wired to `readPayloadIndexedFileImports`
   * over the app's Qdrant by `createAppContext`; optional for the same reason
   * as above.
   */
  readIndexedFileImports?: GraphFacadeDeps["readIndexedFileImports"],
  /**
   * The development-only and runtime packages a tree's manifests declare —
   * evidence for the same test-support exclusion (bd tea-rags-mcp-89k7k.35.3). Wired
   * to `readDeclaredDependencyScopes` over the registered languages' readers
   * by `createAppContext`; optional for the same reason as above.
   */
  readDeclaredTestDependencies?: GraphFacadeDeps["readDeclaredTestDependencies"],
  /**
   * Opens one request window around an architecture read that consumes both
   * file-level facts (bd tea-rags-mcp-2i7lg) — the same window the review wraps.
   */
  withinRequest?: GraphFacadeDeps["withinRequest"],
  /** Whether an id is an indexed test chunk (payload `isTest`) — the graph tools say `testChunk` instead of unknownSymbol. */
  readSymbolIsTest?: GraphFacadeDeps["readSymbolIsTest"],
  /** One-line signatures of graph symbols from the index payload — the call tree's rows (bd tea-rags-mcp-afdpc). */
  readSymbolSignatures?: GraphFacadeDeps["readSymbolSignatures"],
  /** What the architecture reads judge declared boundaries by; `createAppContext` swaps in the draft for `check --draft`. */
  boundaryPolicyLookup: BoundaryPolicyLookup = readBoundaryPolicy,
): CodegraphContext | undefined {
  // Defensive: legacy/mocked configs may omit the codegraph section
  // entirely. Treat that as "disabled" so the `codegraph.enabled` config
  // flag stays the single switch for the feature.
  const { codegraph } = zodConfig;
  if (!codegraph?.enabled) return undefined;

  const rootDir = resolveCodegraphRootDir(codegraph, config.paths.appData);

  // The daemon is the default (and only) write path — base functionality for
  // cross-process single-writer lock safety, not opt-in. The pool is always
  // told the daemon's unix socket so `acquireWrite` proxies mutations to the
  // single daemon process (one RW DuckDB lock per machine). The daemon process
  // itself is spawned lazily on the first write (see lazy wrap below) so this
  // wire step stays side-effect-free — merely wiring (no write) never spawns,
  // which is what keeps the unit suite from launching a real daemon.
  //
  // WHICH daemon (bd tea-rags-mcp-llrja): the spawner and the pool both ask
  // `resolveDaemonClientTarget` at every spawn check and connect, never a
  // wire-time path — after a rebuild under this long-lived process, the daemon
  // spawned from disk keys itself by the NEW build. `daemonPaths` is the
  // wire-time answer, kept for the consumers that only run while this process
  // still matches the build on disk (index runs refuse otherwise, bd
  // tea-rags-mcp-r4z09): worker-thread pools and the run keep-alive.
  const daemonStorageDir = getStorageDir(rootDir);
  const resolveDaemonTarget = () => resolveDaemonClientTarget(daemonStorageDir);
  const daemonPaths = resolveDaemonTarget().paths;

  const ambiguousMode = codegraph.ambiguousResolveMode;
  // Single cross-language symbolId mapper injected into every codegraph
  // symbolId-building consumer (the provider's joinSymbol + the native
  // resolvers). bootstrap/ is the composition layer that may import the
  // concrete; the consumers type it as the contracts `SymbolIdComposer`
  // interface, so the `trajectory/** -> domains/language/**` leaf-domain guard
  // holds. See spec §1a + `.claude/rules/symbolid-convention.md`.
  const symbolIdComposer = new DefaultSymbolIdComposer();
  // Every source language with a codegraph resolver — typescript + javascript +
  // python + ruby + go + java + rust + bash — is served by its NATIVE
  // domains/language/<lang> provider (its own TSCallResolver / … built with
  // `ambiguousMode` threaded via CodegraphDeps). The provider reaches each
  // resolver via `factory.create(lang).resolver`; there is no separate resolver
  // map to thread (the legacy adapter that consumed one was removed by
  // tea-rags-mcp-jh40).

  const spawnCodegraphDaemon = createCodegraphDaemonSpawner({
    codegraph,
    zodConfig,
    rootDir,
    daemonStorageDir,
    resolveDaemonTarget,
  });

  const pool = createCodegraphGraphDbPool({
    codegraph,
    rootDir,
    daemonPaths,
    resolveDaemonTarget,
    daemonStorageDir,
    spawnCodegraphDaemon,
  });

  // Lazy spawn-on-demand: the daemon process is started when a write OR a read
  // is acquired, not at wire time — so `wireCodegraph` stays side-effect-free
  // (the unit test exercises only the wire step and never spawns). The
  // subsequent `DaemonGraphDbClient.init()` retries the socket connect with
  // bounded backoff, absorbing the detached-spawn → connect race. BOTH
  // `acquireWrite` and `acquireReader` must ensure the daemon because in daemon
  // mode the `DaemonGraphDbClient` is the sole accessor for reads too — a query
  // issued before any write would otherwise fail to connect, and
  // GraphFacade.withReadHandle would silently return empty.
  //
  // Checked on EVERY acquire, not once per process (bd tea-rags-mcp-f924y). The
  // daemon idle-exits after 30s and another session's build handshake can drain
  // it, so the daemon this process spawned first is routinely gone by a later
  // acquire. A once-per-process flag turned that into a connect against a socket
  // that no longer existed — 5s of retries, then an unreachable-daemon failure —
  // for every collection the pool had not cached yet. `ensureCodegraphDaemon` is
  // alive-checked first and single-flighted across processes by DaemonLock, so
  // while a daemon runs this is a pid-file probe.
  const ensure = (): void => {
    spawnCodegraphDaemon();
  };
  installLazyCodegraphDaemonSpawn(pool, ensure);

  const temporal = resolveTemporalCochangeConfig(zodConfig);
  // bd tea-rags-mcp-3gz4f — ONE buffer per app context, minted beside the
  // temporal config it drains under: the git provider absorbs per-symbol
  // commit sets into it during the walk, the temporal completion hook drains
  // it at every collection completion. Carried on `CodegraphDeps` so both
  // `wireComposition` call sites hand the same instance to GitTrajectory
  // (createIngestFacade re-runs wireComposition per registry env; the buffer
  // outlives those re-runs). Main-thread only — never part of the worker's
  // serializableConfig.
  const temporalSymbolCommits = temporal ? new InMemoryTemporalSymbolCommitBuffer() : undefined;
  // bd tea-rags-mcp-kv08a — the doc-reference hook's ports: sections cut by the
  // production markdown chunker at the ingest chunk size (the sections an index
  // holds), files read from the tree. Main-thread only, like the hook itself.
  // A config without the ingest section (mocked configs) wires no hook.
  const docChunkSize = zodConfig.ingest?.chunkSize;
  const docReferences =
    docChunkSize === undefined
      ? undefined
      : {
          splitter: new MarkdownDocSectionSplitter({ maxChunkSize: docChunkSize }),
          readProjectFile: readTreeFileText,
          // A link to a tracked but unindexed path (scripts, harness data) is not broken.
          pathExists: treePathExists,
          // bd tea-rags-mcp-ltqx3 — a new section's first stamp comes from git history.
          history: openGitDocHistory,
          // bd tea-rags-mcp-yvicp — a build-regenerated file's targets hash at HEAD, as the tree view reads them.
          // bd tea-rags-mcp-rgogz — a documented env name is broken only when no tracked file spells it.
          trackedEnvNames: gitTrackedEnvNames,
          generatedFiles: { generatedPaths: readLinguistGeneratedPaths, readCommittedText: readHeadFileText },
        };

  const { codegraphWorkerConfig, workerDescriptor } = buildCodegraphWorkerDescriptor({
    codegraph,
    rootDir,
    daemonPaths,
    ambiguousMode,
    temporal,
  });

  const deps: CodegraphDeps = {
    pool,
    composer: symbolIdComposer,
    collectSymbols,
    // Threaded to composition roots so NATIVE language providers (ruby, …) build
    // their resolver with the configured mode.
    ambiguousResolveMode: ambiguousMode,
    residualMenuLimit: codegraph.residual.menuLimit,
    rustDriver: codegraphWorkerConfig.rustDriver,
    // Codegraph-layer exclusion (user-supplied patterns; generated + test
    // files are excluded unconditionally). The shape mirrors
    // `CodegraphExclusionOptions`; the provider builds the actual `Ignore`
    // instance at construction time.
    exclusion: { customPatterns: codegraph.customExcludePatterns ?? [] },
    workerDescriptor,
    // bd tea-rags-mcp-msbg7 — the main-thread provider and its completion hooks
    // record PHASE lines into the pipeline log file; the worker-thread provider
    // gets its own from the enrichment worker entry.
    phaseLog: createPipelinePhaseLog(),
    ...(temporal ? { temporal } : {}),
    ...(temporalSymbolCommits ? { temporalSymbolCommits } : {}),
    ...(docReferences ? { docReferences } : {}),
  };
  const graphFacade = new GraphFacade({
    pool,
    collectionRegistry,
    resolveActiveCollection,
    rustcDriverPresence,
    // An empty graph answer names the sub-collection whose route holds the target (bd tea-rags-mcp-bp46g.3).
    collectionRoute: createWorkingTreeCollectionRoute(collectionRegistry, readDeclaredCollections),
    ...(readImportSpecifiers ? { readImportSpecifiers } : {}),
    ...(readFileCommitCounts ? { readFileCommitCounts } : {}),
    ...(readFileMaintenanceSignals ? { readFileMaintenanceSignals } : {}),
    ...(readIndexedFileImports ? { readIndexedFileImports } : {}),
    ...(readDeclaredTestDependencies ? { readDeclaredTestDependencies } : {}),
    // The development roots' path literals, read from the addressed tree (bd
    // tea-rags-mcp-r8hme.52.19) — the same exclusion the manifests feed.
    ...(readIndexedFileImports ? { readTreeFileText } : {}),
    // The addressed tree's own boundaries.yml, re-read on every call (bd tea-rags-mcp-r8hme.55).
    readBoundaryPolicy: boundaryPolicyLookup,
    // What `boundaries check` cannot judge: files the graph lacks, and changed files without edges.
    readDeclaredChildCollections: (root) => new ProjectConfigDir(root).readCollections().collections,
    canHaveFileEdges: createFileEdgeAdmission(),
    ...(withinRequest ? { withinRequest } : {}),
    ...(readSymbolIsTest ? { readSymbolIsTest } : {}),
    ...(readSymbolSignatures ? { readSymbolSignatures } : {}),
    ...(workingTreeOverlay ? { workingTreeOverlay } : {}),
    ...(indexExists ? { indexExists } : {}),
  });

  // Keep-alive guard for the index run — see `createIndexRunDaemonGuard`. The
  // build handshake goes through THIS pool's `acquireWrite`, the one pool that
  // wires the respawn hook, so a stale daemon is replaced at run start instead
  // of being refused by the first worker-thread pool that meets it.
  const indexRunDaemonGuard = createIndexRunDaemonGuard({
    ensure,
    socketPath: daemonPaths.socketPath,
    verifyDaemonBuild: async (physicalCollectionName) => pool.acquireWrite(physicalCollectionName),
  });

  // The tree build reuses the worker's provider config verbatim, minus what
  // its private clone must not carry (daemon socket, rootDir, temporal). The
  // pool factory module path rides along (S15): the build child resolves the
  // bootstrap-owned pool builder from it.
  const workingTreeGraphRuntime: WorkingTreeGraphCodegraphRuntime = {
    pool,
    providerConfig: {
      languageModulePath: codegraphWorkerConfig.languageModulePath,
      migrationsModulePath: codegraphWorkerConfig.migrationsModulePath,
      poolFactoryModulePath: CODEGRAPH_WORKER_POOL_FACTORY_MODULE_PATH,
      customExcludePatterns: codegraphWorkerConfig.customExcludePatterns,
      ambiguousResolveMode: codegraphWorkerConfig.ambiguousResolveMode,
      dbMemoryLimit: codegraphWorkerConfig.dbMemoryLimit,
      dbThreads: codegraphWorkerConfig.dbThreads,
      rustDriver: codegraphWorkerConfig.rustDriver,
    },
    // The verdicts an index run re-applies after its walk; the tree build
    // re-applies them the same way (`cacheOnly`) to the files it re-walks.
    residual: {
      verdictRootDir: rootDir,
      model: RESIDUAL_MODELS[0],
      threshold: codegraph.residual.kevThreshold,
      menuLimit: codegraph.residual.menuLimit,
      minMenu: codegraph.residual.minMenu,
      noneThreshold: codegraph.residual.noneThreshold,
      originContext: codegraph.residual.originContext,
      ...(codegraph.residual.namePriorAcceptThreshold === undefined
        ? {}
        : { namePriorAcceptThreshold: codegraph.residual.namePriorAcceptThreshold }),
      confirmStage: codegraph.residual.confirmStage,
      fanoutFloor: codegraph.residual.fanoutFloor,
      autoCalibrate: codegraph.residual.autoCalibrate,
    },
  };

  return { deps, graphFacade, pool, indexRunDaemonGuard, workingTreeGraphRuntime };
}

/** The codegraph section of the resolved config, once `wireCodegraph` has seen it enabled. */
type CodegraphZodConfig = NonNullable<ReturnType<typeof getZodConfig>["codegraph"]>;

/** Which daemon a spawn check or connect addresses — re-resolved at every call (bd tea-rags-mcp-llrja). */
type ResolveCodegraphDaemonTarget = () => ReturnType<typeof resolveDaemonClientTarget>;

/** Where the per-collection DuckDB files live: the codegraph `dbPath` override, else app data. */
function resolveCodegraphRootDir(codegraph: CodegraphZodConfig, appData: string): string {
  // Per-collection DuckDB layout: `<rootDir>/codegraph/<collection>.duckdb`.
  // The legacy `CODEGRAPH_DB_PATH` env var, when it points at a
  // directory, is honoured as the rootDir override; pointing at a
  // single file is no longer meaningful under per-collection routing
  // and is treated as the parent directory's leaf override. Default
  // is `paths.appData` so existing installs find their data in the
  // same place.
  return codegraph.dbPath
    ? codegraph.dbPath.endsWith(".duckdb")
      ? dirname(codegraph.dbPath)
      : codegraph.dbPath
    : appData;
}

/**
 * Build the one function that spawns the codegraph daemon with this config's
 * spawn settings — shared by the lazy first-use `ensure` and the pool's
 * stale-build respawn.
 */
function createCodegraphDaemonSpawner(deps: {
  codegraph: CodegraphZodConfig;
  zodConfig: ReturnType<typeof getZodConfig>;
  rootDir: string;
  daemonStorageDir: string;
  resolveDaemonTarget: ResolveCodegraphDaemonTarget;
}): () => void {
  const { codegraph, zodConfig, rootDir, daemonStorageDir, resolveDaemonTarget } = deps;
  // The ONE place the daemon's spawn settings are built. Both spawn paths — the
  // lazy first-use `ensure` below and the pool's stale-build
  // `daemonRestart.respawn` — go through it, so a field added to the spawn
  // settings reaches both (bd tea-rags-mcp-8qzyb: respawn once dropped
  // `memoryLimitMax`, and a replaced daemon's governor ran on the default
  // ceiling).
  const spawnCodegraphDaemon = (): void => {
    const target = resolveDaemonTarget();
    // A tree that is gone has no `entry.js` to launch; the pool names the
    // failure itself (CodegraphClientBuildTreeGoneError).
    if (target.addressing === "build-tree-gone") return;
    ensureCodegraphDaemon(target.paths, {
      rootDir,
      storageDir: daemonStorageDir,
      resources: {
        memoryLimit: codegraph.dbMemoryLimit,
        // Governor ceiling rides the spawn env to the daemon; the in-process
        // pool below intentionally stays at the base limit (daemon-only raise).
        memoryLimitMax: codegraph.dbMemoryLimitMax,
        threads: codegraph.dbThreads,
      },
      // Read here, at spawn time, not at wire time: the wireCodegraph unit
      // test wires a config slice without `core` and never spawns.
      debug: zodConfig.core.debug,
    });
  };
  return spawnCodegraphDaemon;
}

/** Construct the process's codegraph `GraphDbClientPool`, routed through the daemon. */
function createCodegraphGraphDbPool(deps: {
  codegraph: CodegraphZodConfig;
  rootDir: string;
  daemonPaths: CodegraphDaemonPaths;
  resolveDaemonTarget: ResolveCodegraphDaemonTarget;
  daemonStorageDir: string;
  spawnCodegraphDaemon: () => void;
}): GraphDbClientPool {
  const { codegraph, rootDir, daemonPaths, resolveDaemonTarget, daemonStorageDir, spawnCodegraphDaemon } = deps;
  const symbolTableFactory = (): InMemoryGlobalSymbolTable => new InMemoryGlobalSymbolTable();
  // Hydration on first open: `hydrateCodegraphSymbolTable`, shared with the
  // worker pool (`codegraph-symbol-table-hydration.ts`).
  const pool = new GraphDbClientPool({
    rootDir,
    symbolTableFactory,
    applyMigrations: createDatabaseMigrationApplier(),
    // Slice 2 resource ceiling — caps per-collection DuckDB memory at
    // CODEGRAPH_DB_MEMORY_LIMIT (default 2GB) with disk spill into
    // `<rootDir>/codegraph/.spill/`. Without the cap DuckDB defaults
    // to ~80% of system RAM which on large repos pushes the indexing
    // pass OOM (14.3GB seen on ugnest = 5574 files before the cap).
    // `preserveInsertionOrder: false` lets the driver reorder rows
    // for memory wins; cg_symbols queries that need order use ORDER
    // BY explicitly.
    resources: {
      memoryLimit: codegraph.dbMemoryLimit,
      threads: codegraph.dbThreads,
      preserveInsertionOrder: false,
    },
    // Daemon socket — always set. `acquireWrite` routes mutations through a
    // `DaemonGraphDbClient` over this socket, and so does `acquireReader` (see
    // the lazy wrap below); only the direct-mode `acquireRead` attaches
    // READ_ONLY in-process.
    daemonSocketPath: daemonPaths.socketPath,
    // Re-resolved at every connect, through the same rule as the spawner above
    // (bd tea-rags-mcp-llrja).
    daemonClientTarget: resolveDaemonTarget,
    // How the pool reaches the daemon (H4a2): the cached clients + the
    // database-file replacer, constructed HERE — the pool consumes them and
    // constructs no daemon class itself. Carries the options that used to be
    // pool options: the base lifecycle dir (bd tea-rags-mcp-42hno, one-time
    // legacy-layout migration) and the build-version handshake restart (bd
    // tea-rags-mcp-ji56r — a stale daemon of another build is drained and
    // cold-spawned from THIS build via spawnCodegraphDaemon).
    daemonRouting: createDaemonRouting({
      symbolTableFactory,
      initHook: hydrateCodegraphSymbolTable,
      daemonSocketPath: daemonPaths.socketPath,
      daemonClientTarget: resolveDaemonTarget,
      daemonStorageDir,
      daemonRestart: { respawn: spawnCodegraphDaemon },
    }),
    // The pool's own open path never runs in daemon mode (every acquire is
    // routed), but the hook stays so a future direct-mode use hydrates the
    // same way the daemon-side clients do.
    initHook: hydrateCodegraphSymbolTable,
  });
  return pool;
}

/**
 * Wrap the pool's daemon-touching acquires so each one ensures the daemon is
 * running first — the lazy spawn-on-demand `wireCodegraph` documents.
 */
function installLazyCodegraphDaemonSpawn(pool: GraphDbClientPool, ensure: () => void): void {
  const originalAcquireWrite = pool.acquireWrite.bind(pool);
  pool.acquireWrite = async (physicalCollectionName: PhysicalCollectionName) => {
    ensure();
    return originalAcquireWrite(physicalCollectionName);
  };
  const originalAcquireReader = pool.acquireReader.bind(pool);
  pool.acquireReader = async (physicalCollectionName: PhysicalCollectionName) => {
    // A collection with no database is refused by the reader itself (bd
    // tea-rags-mcp-kn2cb) — spawning a daemon only to be refused is waste.
    if (pool.hasDatabase(physicalCollectionName)) ensure();
    return originalAcquireReader(physicalCollectionName);
  };
  // The working-tree graph's base snapshot is taken by the daemon too (its own
  // connection sees the WAL), so the first export of a session must find one
  // running. Same no-database guard as the reader: the pool refuses that itself.
  const originalExportSnapshot = pool.exportSnapshot.bind(pool);
  pool.exportSnapshot = async (physicalCollectionName: PhysicalCollectionName, targetPath: string) => {
    if (pool.hasDatabase(physicalCollectionName)) ensure();
    return originalExportSnapshot(physicalCollectionName, targetPath);
  };
}

// Temporal co-change build (bd tea-rags-mcp-x4rpp): reads the SAME history the
// git trajectory walks — its window, adapter and timeout — so the two share one
// persisted discovery snapshot instead of evicting each other's. Its session
// rule is NOT shared: co-change bursts use a window derived from the history
// (bd tea-rags-mcp-3vg0x). Git history off ⇒ no build; the trajectory still
// registers, empty.
function resolveTemporalCochangeConfig(zodConfig: ReturnType<typeof getZodConfig>): TemporalCochangeConfig | undefined {
  const { trajectoryGit } = zodConfig;
  const temporal: TemporalCochangeConfig | undefined = trajectoryGit?.enabled
    ? {
        windowMonths: trajectoryGit.chunkMaxAgeMonths,
        vcsAdapter: zodConfig.vcs?.adapter ?? "git",
        gitTimeoutMs: trajectoryGit.chunkTimeoutMs,
      }
    : undefined;
  return temporal;
}

// Codegraph worker-pool descriptor (tea-rags-mcp-dz7f). `collection-affinity`
// dispatch — streamFileBatch → finalizeSignals → deferred buildChunkSignals
// share the per-collection symbolTable on the worker's cached provider, so
// all calls for one collection must pin to the same thread. The
// serializableConfig carries ONLY plain data (paths + flags); the worker
// rebuilds the GraphDbClientPool + LanguageFactory in-thread via
// `createCodegraphEnrichmentProvider`. `collectionName` is bound per-call by
// the executor's affinity routing — left undefined here (provider built
// before any collection is pinned). The daemon socket is always set: the
// worker connects to the SAME multi-client daemon that owns the RW lock.
function buildCodegraphWorkerDescriptor(deps: {
  codegraph: CodegraphZodConfig;
  rootDir: string;
  daemonPaths: CodegraphDaemonPaths;
  ambiguousMode: CodegraphZodConfig["ambiguousResolveMode"];
  temporal: TemporalCochangeConfig | undefined;
}): { codegraphWorkerConfig: CodegraphWorkerConfig; workerDescriptor: WorkerEnrichmentDescriptor } {
  const { codegraph, rootDir, daemonPaths, ambiguousMode, temporal } = deps;
  const codegraphWorkerConfig: CodegraphWorkerConfig = {
    languageModulePath: LANGUAGE_MODULE_PATH,
    migrationsModulePath: DATABASE_MIGRATIONS_MODULE_URL,
    // S15: the worker-side pool is built by the bootstrap-owned factory,
    // reached by module path — the domain runtime constructs no duckdb class.
    poolFactoryModulePath: CODEGRAPH_WORKER_POOL_FACTORY_MODULE_PATH,
    daemonSocketPath: daemonPaths.socketPath,
    rootDir,
    customExcludePatterns: codegraph.customExcludePatterns ?? [],
    dbMemoryLimit: codegraph.dbMemoryLimit,
    dbThreads: codegraph.dbThreads,
    ambiguousResolveMode: ambiguousMode,
    residualMenuLimit: codegraph.residual.menuLimit,
    rustDriver: rustCallSiteSourceConfigOf(codegraph),
    ...(temporal ? { temporal } : {}),
  };
  const workerDescriptor: WorkerEnrichmentDescriptor = {
    providerModulePath: CODEGRAPH_PROVIDER_MODULE_PATH,
    providerFactoryExport: "createCodegraphEnrichmentProvider",
    dispatch: "collection-affinity",
    // Pass-1 extraction (parse + walk) may leave the pinned worker — it is pure
    // per file, and pinning it is what made a taxdome recompute run one worker
    // flat while the other three sat 99.96% idle. Everything stateful still
    // rides the affinity binding above; `CODEGRAPH_PASS1_FANOUT=0` opts out.
    extractionFanout: true,
    // …and a mixed-language run may be served by one pinned worker per language
    // partition, so the languages' pass-2 windows overlap instead of adding up
    // (bd tea-rags-mcp-sgo8v). Partitioned by the SAME table the walk stamps
    // `FileExtraction.language` from. `CODEGRAPH_LANGUAGE_AFFINITY=0` opts out.
    languageAffinity: { partitionByExtension: CODEGRAPH_LANGUAGE_BY_EXTENSION },
    serializableConfig: codegraphWorkerConfig,
  };
  return { codegraphWorkerConfig, workerDescriptor };
}

/**
 * `codegraph.rustDriver` as the rustc call-site source config every resolving
 * thread builds from (bd s3i8m T8). Spawning is allowed here; the working-tree
 * graph build narrows it to reuse-only itself.
 */
function rustCallSiteSourceConfigOf(codegraph: CodegraphZodConfig): RustCallSiteSourceConfig {
  const { enabled, path, jobs, timeoutSec, maxRssMb } = codegraph.rustDriver;
  return {
    enabled,
    ...(path ? { path } : {}),
    ...(jobs === undefined ? {} : { jobs }),
    timeoutSec,
    maxRssMb,
    spawn: "allowed",
  };
}

/**
 * Everything an ingest slice reuses across projects: live infrastructure
 * handles and the descriptor sets that do not vary with a project's env.
 *
 * Qdrant and the codegraph pool are process-owned by necessity — a per-project
 * client would mean a second backend connection and a second DuckDB writer, so
 * QDRANT_URL stays the server's. The embedding provider and its guard are
 * per embedding IDENTITY instead (bd tea-rags-mcp-b91f5): a project slice built
 * from a registry env naming another model gets that model's provider from
 * `RegistryCollectionEmbeddingsResolver`, shared with every query of that
 * project; a slice whose config matches the server's shares the server's.
 */
interface IngestSliceDeps {
  qdrant: QdrantManager;
  embeddings: EmbeddingProvider;
  modelGuard: EmbeddingModelGuardPort;
  /**
   * The provider a collection's registry stamp resolves to, undefined when no
   * stamp names a model — what `infraHealth.embedding` describes (bd tea-rags-mcp-ay678).
   */
  embeddingsForCollection?: (collectionName: string) => Promise<EmbeddingProvider | undefined>;
  /** Why a collection's registry stamp does not resolve — `infraHealth.embeddingStamp` (bd tea-rags-mcp-csprg). */
  embeddingStampFailure?: EmbeddingStampHealthReader;
  statsCache: StatsCache;
  collectionRegistry: CollectionRegistry;
  snapshotDir: string;
  enrichmentExecutor: WorkerPoolEnrichmentExecutor;
  codegraphDeps?: CodegraphDeps;
  codegraphPool?: GraphDbClientPool;
  indexRunDaemonGuard?: IndexRunDaemonGuard;
  /** Where the residual verdict stores live — the codegraph root. Set only when codegraph is wired. */
  residualVerdictRootDir?: string;
  payloadSignals: CompositionContext["allPayloadSignalDescriptors"];
  statsAccumulators: CompositionContext["allStatsAccumulators"];
  reranker: CompositionContext["reranker"];
  /** Re-armed after every index run, so a later drift is reported again. */
  driftReporter: IndexDriftReporter;
  /**
   * The per-collection footprint — what a first index seeds from a sibling
   * working tree with (bd tea-rags-mcp-k8gac). Process-wide like the Qdrant and
   * codegraph handles it wraps.
   */
  footprintFactory: CollectionFootprintFactory;
  /** The purge `clear_index` runs a cleared project's sub-collections through (bd tea-rags-mcp-bp46g.6). */
  footprintPurger: CollectionFootprintPurger;
}

/**
 * The docDrift.ignore scopes of a collection, read live from its project root's
 * `.tea-rags/` (config.yml globs + ignoring sub-collections). An unregistered
 * collection ignores nothing; an invalid declaration throws `ProjectConfigError`.
 */
function createDocDriftIgnoreLookup(registry: Pick<CollectionRegistry, "get">): DocDriftIgnoreLookup {
  return (collectionName) => {
    const root = registry.get(collectionName)?.path;
    return root === undefined ? [] : new ProjectConfigDir(root).readDocDriftIgnoreScopes();
  };
}

/**
 * The enrichment providers this configuration actually runs: the registry's
 * full list minus what a user-visible toggle switches off. Git is constructed
 * inside GitTrajectory at composition time with proper config, so the registry
 * returns a ready-to-use provider list; bootstrap applies `enableGitMetadata`
 * here rather than inside a facade, which keeps IngestFacade free of provider
 * construction and config-aware filtering.
 *
 * Two consumers, one list: the ingest slice enriches with exactly these, and
 * the enrichment health report (status + metrics) is FRAMED on exactly these
 * (bd tea-rags-mcp-x2u65). Filtering in one of the two places only would let a
 * disabled provider keep a health row, or an enabled one lose it.
 */
function activeEnrichmentProviders(
  registry: CompositionContext["registry"],
  trajectoryIngest: AppConfig["trajectoryIngest"],
) {
  return registry.getAllEnrichmentProviders().filter((p) => p.key !== "git" || trajectoryIngest.enableGitMetadata);
}

/**
 * The slice a facade whose own env turns codegraph off is built from: the
 * process's codegraph handles removed. Per-project and per-collection facades
 * spread the process slice, so without this they would inherit the process's
 * codegraph whatever their env says.
 */
function withoutCodegraph(shared: IngestSliceDeps): IngestSliceDeps {
  const slice = { ...shared };
  delete slice.codegraphDeps;
  delete slice.codegraphPool;
  delete slice.indexRunDaemonGuard;
  delete slice.residualVerdictRootDir;
  return slice;
}

/**
 * Build the ingest slice for ONE configuration.
 *
 * Called once per distinct env: at startup for the server's own config, and
 * again per project whose registry env differs (see `ProjectIngestFactory`).
 * Everything env-dependent is rebuilt — the enrichment providers (git chunk
 * concurrency and friends live on the provider), the pipelines, the chunk
 * sizing, the tuning, and the env snapshot recorded back into the registry —
 * while `shared` supplies the handles that must stay process-wide.
 */
export async function createIngestFacade(
  zodConfig: ReturnType<typeof getZodConfig>,
  config: AppConfig,
  processSlice: IngestSliceDeps,
): Promise<IngestFacade> {
  const shared = zodConfig.codegraph.enabled ? processSlice : withoutCodegraph(processSlice);
  const facadeComposition = await wireComposition(zodConfig, shared.codegraphDeps);
  const enrichmentProviders = activeEnrichmentProviders(facadeComposition.registry, config.trajectoryIngest);

  const pipelineTuning = {
    pipelineConfig: buildPipelineConfig(
      zodConfig.ingest.tune.pipelineConcurrency,
      zodConfig.embedding.tune,
      zodConfig.qdrantTune,
      { pipelineConcurrencyUserSet: zodConfig.flags.userSetPipelineConcurrency },
    ),
    chunkerPoolSize: zodConfig.ingest.tune.chunkerPoolSize,
    fileConcurrency: zodConfig.ingest.tune.fileConcurrency,
  };

  return new IngestFacade({
    // The status doc drift line counts no doc the project's docDrift.ignore declares.
    ...(shared.collectionRegistry
      ? { docDriftIgnoreLookup: createDocDriftIgnoreLookup(shared.collectionRegistry) }
      : {}),
    qdrant: shared.qdrant,
    embeddings: shared.embeddings,
    embeddingIdentity: embeddingIdentityOf(zodConfig.embedding),
    config: withLanguageIgnoreContributions(config.ingestCode),
    // kc93 + w2dlu: run-scoped blob reader from the GIT_ADAPTER-selected
    // adapter; es-git selection fail-louds here on first git blob read.
    blobReaderFactory: async (repoRoot: string) =>
      (await VcsAdapterFactory.create(zodConfig.vcs.adapter, repoRoot)).createBlobBatchReader(),
    trajectoryConfig: config.trajectoryIngest,
    statsCache: shared.statsCache,
    allPayloadSignals: shared.payloadSignals,
    statsAccumulators: shared.statsAccumulators,
    reranker: shared.reranker,
    deleteConfig: {
      batchSize: zodConfig.qdrantTune.deleteBatchSize,
      concurrency: zodConfig.qdrantTune.deleteConcurrency,
    },
    pipelineTuning,
    syncTuning: {
      concurrency: zodConfig.ingest.tune.pipelineConcurrency,
      ioConcurrency: zodConfig.ingest.tune.ioConcurrency,
    },
    snapshotDir: shared.snapshotDir,
    modelGuard: shared.modelGuard,
    collectionRegistry: shared.collectionRegistry,
    rustcDriverPresence,
    driftReporter: shared.driftReporter,
    teaRagsVersion: pkg.version,
    // Per-language code versions of THIS build, stamped onto the registry entry
    // by the runs that actually rebuild a language layer (bd tea-rags-mcp-frwka).
    languageCodeVersions: facadeComposition.languageCodeVersions,
    // Which files each chunk-set bump touched: lets a scoped force advance the
    // stamps its selection covered (bd tea-rags-mcp-j4oww).
    languageChunkSetBumpScopes: facadeComposition.languageChunkSetBumpScopes,
    // The env families this run set explicitly — never a bare code default
    // (bd tea-rags-mcp-h4l6k; the full resolved set is buildRegistryEnvSnapshot).
    // Built AFTER the adaptive adjustments in resolveInfrastructure
    // (GPU-calibrated batch size, embedded delete tuning) so user-set values
    // reflect what actually ran.
    envSnapshot: buildPinnedRegistryEnvSnapshot(zodConfig, resolveDomainEnvCodeDefaults()),
    enrichmentProviders,
    codegraphPool: shared.codegraphPool,
    // Per configuration: a project whose env turns codegraph off gets no pass,
    // and its own `CODEGRAPH_RESIDUAL_*` values drive the one it gets.
    residualResolution:
      zodConfig.codegraph?.enabled && shared.codegraphPool && shared.residualVerdictRootDir !== undefined
        ? new ResidualResolutionOps({
            rootDir: shared.residualVerdictRootDir,
            codegraphPool: shared.codegraphPool,
            config: zodConfig.codegraph.residual,
          })
        : undefined,
    indexRunDaemonGuard: shared.indexRunDaemonGuard,
    enrichmentExecutor: shared.enrichmentExecutor,
    declaredTestFileFinder: createDeclaredTestFileFinder(facadeComposition.languageFactory),
    footprintFactory: shared.footprintFactory,
    footprintPurger: shared.footprintPurger,
    healthCheckRetryAttempts: zodConfig.embedding.tune.healthCheckRetryAttempts,
    healthCheckRetryDelayMs: zodConfig.embedding.tune.healthCheckRetryDelayMs,
    // Managed pool provisioning state for infraHealth (bd tea-rags-mcp-lfs8e.8).
    llamaServerPoolHealth: processLlamaServerPoolRuntime(),
    ...(shared.embeddingsForCollection ? { embeddingsForCollection: shared.embeddingsForCollection } : {}),
    ...(shared.embeddingStampFailure ? { embeddingStampFailure: shared.embeddingStampFailure } : {}),
  });
}

/** What the entry point building an AppContext declares about its own process. */
export interface AppContextOptions {
  /** Notified while a startup TurboQuant collection migration's optimizer pass runs (CLI, over IPC). */
  onTurboMigration?: TurboMigrationListener;
  /**
   * Notified while an unreachable Ollama is waited for (CLI, over IPC), so the
   * wait shows on screen instead of passing in silence (bd tea-rags-mcp-umatc).
   */
  onEmbeddingRecoveryWait?: (event: OllamaRecoveryWaitEvent) => void;
  /**
   * Watch every linked working tree a read addressed and re-warm its delta
   * after edits settle (WTO unbounded delta). Only the long-lived MCP server
   * declares it; a one-shot process (`tea-rags call`, CLI commands) would hold
   * fs handles it never benefits from. Default `false`.
   */
  watchWorkingTrees?: boolean;
  /**
   * Start, in the background, the managed llama-server pools the registered
   * projects resolve to (bd tea-rags-mcp-lfs8e.8) — never the ambient model's,
   * which provisions on its first embed. Only the long-lived MCP server
   * declares it; a one-shot process leaves every pool to the provider's first
   * embed, so a command that never embeds never downloads or launches one.
   * Default `false`.
   */
  eagerManagedPoolStart?: boolean;
  /**
   * The architecture report judges by `.tea-rags/boundaries.draft.yml` instead
   * of `boundaries.yml`, which is then not read (`tea-rags boundaries check
   * --draft`, bd tea-rags-mcp-sb7uw). Reviews keep to the declaration.
   * Default `false`.
   */
  judgeBoundaryDraft?: boolean;
}

export async function createAppContext(config: AppConfig, options?: AppContextOptions): Promise<AppContext> {
  const zodConfig = getZodConfig();
  setDebug(zodConfig.core.debug);
  // Process-owned classifier knobs (generated globs, minified threshold): the
  // classifier reads no env itself (bd tea-rags-mcp-82ztq).
  installFileClassificationSettings(zodConfig.fileClassification);

  const infra = await resolveInfrastructure(
    config,
    zodConfig,
    options?.onTurboMigration,
    options?.onEmbeddingRecoveryWait,
    options?.eagerManagedPoolStart,
  );
  // Registry must exist before wireCodegraph because GraphFacade resolves
  // the `{ collection, project, path }` triad through it. startWatching()
  // is deferred until later — registry construction alone is side-effect
  // free, so creating it early costs nothing.
  const collectionRegistry = new CollectionRegistry(config.paths.appData, {
    envCodeDefaults: () => resolveRegistryEnvCodeDefaults(resolveDomainEnvCodeDefaults()),
    codegraphDataProbe: collectionHoldsCodegraphData,
  });
  const resolveActiveCollection = async (name: string): Promise<PhysicalCollectionName> =>
    infra.qdrant.aliases.resolveActive(name);
  // The registry, not this process's env, decides how a collection is embedded
  // (bd tea-rags-mcp-b91f5): every query-time embed, the working tree's dense
  // floor and each project's ingest slice take their provider + guard from
  // here. The project's env is resolved by `ProjectIngestFactory#envForEntry`
  // (built below, read at request time) — the same rule an index run uses.
  const endpointDownVerdicts = new EmbeddingEndpointDownVerdictStore(config.paths.embeddingEndpointHealth);
  const collectionEmbeddings = new RegistryCollectionEmbeddingsResolver({
    registry: collectionRegistry,
    envForEntry: (entry): Record<string, string> => projectIngestFactory.envForEntry(entry, { mode: "live" }),
    parseEmbeddingConfig: (env) => parseAppConfigZod(env).embedding,
    buildBinding: infra.buildEmbeddingBinding,
    ambient: {
      config: infra.embeddingConfig,
      binding: { embeddings: infra.embeddings, modelGuard: infra.modelGuard },
    },
    // The same auto-detect the process provider got, for a registry env that
    // leaves the provider open (bd tea-rags-mcp-lfs8e.8). Never written back.
    chooseEmbeddingProvider: async (embedding) =>
      resolveEmbeddingProviderChoice(embedding, { fetch: async (input, init) => fetch(input, init) }),
    // The providers' cross-process "endpoint down" verdicts: an auto-detected
    // external server that died is chosen again, not kept (bd tea-rags-mcp-qveqf).
    endpointDownSince: (url) => endpointDownVerdicts.liveVerdicts().find((verdict) => verdict.url === url)?.downAt,
  });
  // The working tree's delta read path (bd tea-rags-mcp-xi2r9): stores, chunk
  // layer, warm queue, watcher, tree-graph cache and the one overlay every read
  // surface shares. `projectIngestFactory` and `codegraphContext` are built
  // further down and only read at request (or sweep) time, so the section takes
  // them late-bound.
  const {
    workingTreeWriter,
    workingTreeChunkLayer,
    workingTreeDeltaWarmer,
    workingTreeWatcher,
    workingTreeChangeClock,
    workingTreeGraphCache,
    workingTreeOverlay,
    readWorkingTreeFileChunks,
    workingTreeFileFilter,
    stopWorkingTreeChunkSweep,
    stopWorkingTreeGitSignalSweep,
    stopWorkingTreeBasePointSweep,
  } = createWorkingTreeSection({
    config,
    zodConfig,
    options,
    infra,
    collectionRegistry,
    resolveActiveCollection,
    collectionEmbeddings,
    projectIngestFactory: () => projectIngestFactory,
    codegraphContext: () => codegraphContext,
  });
  // The query clock of an index (bd tea-rags-mcp-zwu7m): its stamped
  // TRAJECTORY_GIT_ANCHOR mode and indexed commit, one resolver per process so
  // the commit time is read once per (collection, indexedCommit).
  const historyAnchor = new IndexHistoryAnchorResolver({ collectionRegistry });
  // One existence check for every read tool that resolves a tree (live round-3 D3).
  const indexExists = async (collectionName: string): Promise<boolean> => infra.qdrant.collectionExists(collectionName);
  // The language factory is composed after the codegraph context (which the
  // composition consumes), so the manifest readers are looked up at call time
  // (bd tea-rags-mcp-89k7k.35.3).
  const manifestLanguages: { factory?: LanguageFactoryDescriptor } = {};
  const readTreeDependencyScopes = (root: string): DeclaredDependencyScopes =>
    readDeclaredDependencyScopes(root, collectTestDependencyManifestSources(manifestLanguages.factory));
  // One file-facts scan per request: the report and the review each open a
  // window on this reader, inside which both facts ride one Qdrant scroll
  // (bd tea-rags-mcp-i2zr8, tea-rags-mcp-2i7lg).
  const requestFileFacts = new RequestScopedFileFactsReader(infra.qdrant);
  const codegraphContext = wireCodegraph(
    config,
    zodConfig,
    collectionRegistry,
    resolveActiveCollection,
    async (collectionName, relPaths) => readPayloadImportSpecifiers(infra.qdrant, collectionName, relPaths),
    async (collectionName) => readPayloadFileCommitCounts(infra.qdrant, collectionName),
    workingTreeOverlay,
    indexExists,
    async (collectionName) => requestFileFacts.readFileMaintenanceSignals(collectionName),
    async (collectionName) => requestFileFacts.readIndexedFileImports(collectionName),
    readTreeDependencyScopes,
    async (request) => requestFileFacts.withinRequest(request),
    async (collectionName, symbolId) => readPayloadSymbolIsTest(infra.qdrant, collectionName, symbolId),
    async (collectionName, symbolIds) => readPayloadSymbolSignatures(infra.qdrant, collectionName, symbolIds),
    options?.judgeBoundaryDraft ? readBoundaryDraftPolicy : readBoundaryPolicy,
  );
  // Swept with the chunk store's schedule (first after 2 min, then every 6 h,
  // unref'd, throttled across processes by a stamp) — here,
  // after `codegraphContext` exists: snapshot retention compares against the
  // live base graph.
  const stopWorkingTreeGraphSweep = scheduleWorkingTreeGraphSweep(workingTreeGraphCache);
  const composition = await wireComposition(zodConfig, codegraphContext?.deps);
  manifestLanguages.factory = composition.languageFactory;

  const { tracePathOps, ontologyReportOps, docDriftQuery } = createCodegraphOpsSection({
    codegraphContext,
    infra,
    composition,
    collectionRegistry,
    resolveActiveCollection,
    workingTreeOverlay,
    indexExists,
    historyAnchor,
    // The sections the index cut (bd tea-rags-mcp-jlt9n); no ingest section → none.
    docSectionSplitter:
      zodConfig.ingest?.chunkSize === undefined
        ? undefined
        : new MarkdownDocSectionSplitter({ maxChunkSize: zodConfig.ingest.chunkSize }),
  });

  const statsCache = new StatsCache(config.paths.snapshots);

  const registryWatchStop = collectionRegistry.startWatching();

  const essentialTrajectoryFields = composition.registry.getEssentialPayloadKeys();
  // Complements the payload-key axis, never merges into it: a grammar or
  // resolver bump leaves every payload key identical while relocating chunk
  // boundaries or retargeting edges (bd tea-rags-mcp-frwka).
  const languageVersionDriftMonitor = new LanguageVersionDriftMonitor(
    collectionRegistry,
    statsCache,
    composition.languageCodeVersions,
    composition.languageChunkSetBumpScopes,
  );
  const driftReporter = createIndexDriftReporter({
    config,
    zodConfig,
    collectionRegistry,
    statsCache,
    composition,
    languageVersionDriftMonitor,
  });

  const { ingest, projectIngestFactory, projectRegistryOps, worktreeOps } = await createIngestSection({
    config,
    zodConfig,
    infra,
    collectionRegistry,
    collectionEmbeddings,
    statsCache,
    composition,
    driftReporter,
    codegraphContext,
  });
  const { explore, namingLexiconOps, reviewFacade } = createExploreSection({
    zodConfig,
    infra,
    collectionRegistry,
    resolveActiveCollection,
    collectionEmbeddings,
    statsCache,
    composition,
    essentialTrajectoryFields,
    codegraphContext,
    projectIngestFactory,
    workingTreeOverlay,
    readWorkingTreeFileChunks,
    workingTreeFileFilter,
    historyAnchor,
    indexExists,
    readTreeDependencyScopes,
    requestFileFacts,
  });
  // App-layer ops (bd tea-rags-mcp-0qaht.12): composed by the api composition
  // root and injected as ready handlers — createApp's own fallback exists only
  // for callers that hand bare AppDeps handles.
  const appOps = composeAppOps({
    qdrant: infra.qdrant,
    embeddings: infra.embeddings,
    quantizationScalar: zodConfig.qdrantTune.quantizationScalar,
    turboQuant: zodConfig.qdrantTune.turboQuant,
    modelGuard: infra.modelGuard,
    codegraphPool: codegraphContext?.pool,
  });
  // A sub-collection's identity drift, read by its index run, its status row
  // and a named child's status alike (bd tea-rags-mcp-bp46g.2).
  const childIdentityDrift = (
    ...args: Parameters<ProjectIngestFactory["identityDriftForCollection"]>
  ): ReturnType<ProjectIngestFactory["identityDriftForCollection"]> =>
    projectIngestFactory.identityDriftForCollection(...args);
  const app = createApp({
    qdrant: infra.qdrant,
    embeddings: infra.embeddings,
    ingest,
    ingestForPath: async (path, runOptions) => projectIngestFactory.forPath(path, runOptions),
    ingestForCollection: async (child, runOptions) => projectIngestFactory.forCollection(child, runOptions),
    identityDriftForPath: (path, runOptions) => projectIngestFactory.identityDriftFor(path, runOptions),
    identityDriftForCollection: childIdentityDrift,
    projectCollectionsIndexOps: new ProjectCollectionsIndexOps({
      registry: collectionRegistry,
      readCollections: (root) => new ProjectConfigDir(root).readCollections(),
      ingestForMain: async (path, runOptions) => projectIngestFactory.forPath(path, runOptions),
      ingestForCollection: async (child, runOptions) => projectIngestFactory.forCollection(child, runOptions),
      identityDriftForCollection: childIdentityDrift,
      unmatchedRecipePathsOf: async (root, collectionName) => {
        const recipes = await readPayloadRecipes(infra.qdrant, collectionName);
        return unmatchedRecipePathsIn(
          root,
          recipes.map(({ relativePath, recipe }) => ({ relativePath, paths: recipe.paths })),
        );
      },
    }),
    projectCollectionsStatusOps: new ProjectCollectionsStatusOps({
      registry: collectionRegistry,
      registryLookup: collectionRegistry,
      readCollections: (root) => new ProjectConfigDir(root).readCollections(),
      admissionDigest: async (root) => (await projectIngestFactory.forPath(root)).admissionDigest(root),
      identityDriftForCollection: childIdentityDrift,
      rejectedRecipeFilesOf: async (collectionName) =>
        new SkippedFileStore(config.paths.snapshots, collectionName).rejectedRecipeFiles(),
    }),
    workingTreeIndexOf: async (path) => explore.workingTreeIndexOf(path),
    explore,
    reranker: composition.reranker,
    driftReporter,
    projectRegistryOps,
    collectionOps: appOps.collection,
    documentOps: appOps.document,
    quantizationScalar: zodConfig.qdrantTune.quantizationScalar,
    turboQuant: zodConfig.qdrantTune.turboQuant,
    modelGuard: infra.modelGuard,
    graphFacade: codegraphContext?.graphFacade,
    tracePathOps,
    namingLexiconOps,
    reviewFacade,
    ontologyReportOps,
    docDriftQuery,
    recipeOps: new RecipeOps({
      qdrant: infra.qdrant,
      registry: collectionRegistry,
      declarationsOf: readCollectionDeclarations,
      indexExists,
      embeddings: collectionEmbeddings,
      statsCache,
      misses: new RecipeMissStore(config.paths.snapshots),
    }),
    codegraphPool: codegraphContext?.pool,
    registeredProviderKeys: new Set(composition.registry.getRegisteredKeys()),
  });

  const cleanup = createAppContextCleanup({
    infra,
    codegraphContext,
    registryWatchStop,
    workingTreeWriter,
    workingTreeChunkLayer,
    workingTreeDeltaWarmer,
    workingTreeWatcher,
    workingTreeChangeClock,
    workingTreeGraphCache,
    stopWorkingTreeChunkSweep,
    stopWorkingTreeGitSignalSweep,
    stopWorkingTreeBasePointSweep,
    stopWorkingTreeGraphSweep,
  });

  return {
    app,
    worktreeOps,
    resolveCodegraphResidual: async (path, model, options) => ingest.resolveCodegraphResidual(path, model, options),
    calibrateCodegraphResidual: async (path, model, options) => ingest.calibrateCodegraphResidual(path, model, options),
    scanProject: async (path) => (await projectIngestFactory.forPath(path)).scanProject(path),
    listFilesMissingFromGraph: async (path, collectionName, storedPaths) =>
      (await projectIngestFactory.forPath(path)).listFilesMissingFromStore(path, {
        providerKey: CODEGRAPH_SYMBOLS_PROVIDER_KEY,
        collectionName,
        storedPaths,
      }),
    findOutdatedGraphLanguages: (collectionName, languages) =>
      languageVersionDriftMonitor.findOutdatedGraphLanguages(collectionName, languages),
    ...(codegraphContext ? { boundaryGraph: codegraphContext.graphFacade } : {}),
    schemaBuilder: composition.schemaBuilder,
    healthProbes: {
      checkQdrant: async () => infra.qdrant.checkHealth(),
      checkEmbedding: async () => infra.embeddings.checkHealth(),
      qdrantUrl: infra.qdrant.url,
      embeddingProvider: infra.embeddings.getProviderName(),
      ...(infra.embeddings.getBaseUrl ? { embeddingUrl: infra.embeddings.getBaseUrl() } : {}),
    },
    resolveIndexEntry: (path) => app.resolveBaseIndexEntry(collectionRegistry, path),
    embeddedRelease: infra.embeddedRelease,
    cleanup,
  };
}

type ResolveActiveCollection = (name: string) => Promise<PhysicalCollectionName>;

/** What `createWorkingTreeSection` builds the working tree's delta read path from. */
interface WorkingTreeSectionDeps {
  config: AppConfig;
  zodConfig: ReturnType<typeof getZodConfig>;
  options: AppContextOptions | undefined;
  infra: InfraContext;
  collectionRegistry: CollectionRegistry;
  resolveActiveCollection: ResolveActiveCollection;
  collectionEmbeddings: RegistryCollectionEmbeddingsResolver;
  /** Late-bound: built after this section, read only at request time. */
  projectIngestFactory: () => ProjectIngestFactory;
  /** Late-bound: wired after this section, read only at request (or sweep) time. */
  codegraphContext: () => CodegraphContext | undefined;
}

/** The working tree's delta read path, and the handles cleanup releases. */
interface WorkingTreeSection {
  workingTreeWriter: ReturnType<typeof createWorkingTreeFileWriter>;
  workingTreeChunkLayer: ReturnType<typeof createWorkingTreeChunkLayer>;
  workingTreeDeltaWarmer: WorkingTreeDeltaWarmer;
  workingTreeWatcher: WorkingTreeWatcher | undefined;
  workingTreeChangeClock: WorkingTreeChangeClock | undefined;
  workingTreeGraphCache: WorkingTreeGraphCache;
  workingTreeOverlay: WorkingTreeOverlay;
  /**
   * Given files' rows as the tree holds them — the overlay's chunk layer under
   * the base index's chunker config, for a reader that names its files itself
   * rather than reading the delta (the review's touched tests, bd
   * tea-rags-mcp-89k7k.34).
   */
  readWorkingTreeFileChunks: NonNullable<ReviewChangesOpsDeps["readTreeChunks"]>;
  /** The ingest admission rule the overlay measures a tree with — the review admits untracked paths by it too. */
  workingTreeFileFilter: NonNullable<ReviewChangesOpsDeps["createFileFilter"]>;
  stopWorkingTreeChunkSweep: ReturnType<typeof scheduleWorkingTreeChunkSweep>;
  stopWorkingTreeGitSignalSweep: ReturnType<typeof scheduleWorkingTreeGitSignalSweep>;
  stopWorkingTreeBasePointSweep: ReturnType<typeof scheduleWorkingTreeBasePointSweep>;
}

/**
 * Build the working tree's delta read path: the persistent stores and their
 * sweeps, the chunk layer and its warm queue, the watcher, the tree-graph cache
 * and the one `WorkingTreeOverlay` every read surface shares.
 */
function createWorkingTreeSection(deps: WorkingTreeSectionDeps): WorkingTreeSection {
  const {
    config,
    zodConfig,
    options,
    infra,
    collectionRegistry,
    resolveActiveCollection,
    collectionEmbeddings,
    projectIngestFactory,
    codegraphContext,
  } = deps;
  // Delta files chunked the way ingest stores them (bd tea-rags-mcp-xi2r9.3):
  // the production `ChunkerPool` (its worker and the language module path it
  // injects are the ones `BaseIndexingPipeline#createChunkerPool` forks), sized
  // like ingest's (see below), released after 60 s idle and on dispose. The payload is shaped by the builder ingest's pipeline uses.
  // Behind its memory cache, a persistent store under `<appData>/working-tree`
  // keeps chunked files across restarts; it is swept (if no process swept it
  // within 6 h) after a start-up delay and every 6 h on unref'd timers — never
  // on a request — stopped, and an in-flight sweep aborted, by cleanup. Rows are keyed by this package version
  // too, so an upgraded chunker never serves an older build's ids.
  const workingTreePayloadBuilder = new StaticPayloadBuilder();
  // Every working-tree store writes through ONE writer, and cleanup closes it:
  // a `tea-rags call` exits right after cleanup, and a write of background
  // warm-up work still in flight was cut between its temp and its rename
  // (bd tea-rags-mcp-xi2r9, B1).
  const workingTreeWriter = createWorkingTreeFileWriter();
  const workingTreeChunkStore = createWorkingTreeChunkStore({
    rootDir: join(config.paths.appData, "working-tree"),
    writer: workingTreeWriter,
  });
  const stopWorkingTreeChunkSweep = scheduleWorkingTreeChunkSweep(workingTreeChunkStore);
  const workingTreeGitSignalStore = createWorkingTreeGitSignalStore({
    rootDir: join(config.paths.appData, "working-tree"),
    writer: workingTreeWriter,
  });
  const stopWorkingTreeGitSignalSweep = scheduleWorkingTreeGitSignalSweep(workingTreeGitSignalStore);
  // The touched files' light base points (ids, spans) per index revision, so a
  // one-shot `tea-rags call` does not re-scroll every touched path.
  const workingTreeBasePointStore = createWorkingTreeBasePointStore({
    rootDir: join(config.paths.appData, "working-tree"),
    writer: workingTreeWriter,
  });
  const stopWorkingTreeBasePointSweep = scheduleWorkingTreeBasePointSweep(workingTreeBasePointStore);
  // The delta has no file cap (WTO unbounded delta), so the layer's pool is
  // ingest's chunker pool size, and a call chunks that many files at once.
  const workingTreeChunkerPoolSize = Math.max(
    1,
    zodConfig.ingest.tune.chunkerPoolSize ?? resolveDomainEnvCodeDefaults().chunkerPoolSize,
  );
  // One content-hash memo for the tree's files: the chunk layer hashes the
  // delta through it, and a view's `readTreeFile` (a small file's find_symbol
  // text, bd tea-rags-mcp-03yel) reads through it and seeds it.
  const workingTreeContentHashes = new WorkingTreeContentHashes();
  const workingTreeChunkLayer = createWorkingTreeChunkLayer({
    createPool: (chunkerConfig) => new ChunkerPool(workingTreeChunkerPoolSize, chunkerConfig),
    chunkFile: async (pool, file) => buildFileChunkPoints(pool, file, workingTreePayloadBuilder),
    idleShutdownMs: 60_000,
    store: workingTreeChunkStore,
    chunkerBuildId: pkg.version,
    concurrency: workingTreeChunkerPoolSize,
    contentHashes: workingTreeContentHashes,
  });
  // One delta warm queue per process over the layer: every view chunks through
  // it (one batch in flight, live before background), waits at most
  // WORKING_TREE_WARM_WAIT_MS, and answers the files not yet warm from the index.
  const workingTreeDeltaWarmer = new WorkingTreeDeltaWarmer({ layer: workingTreeChunkLayer });
  const workingTreeFileFilter = createWorkingTreeFileFilter(config.ingestCode);
  // Only the long-lived server watches the linked trees its reads address: a
  // settled burst of edits re-measures the tree and re-warms it in the
  // background (`WorkingTreeOverlay#prewarm`, bound to the overlay built below).
  const workingTreeWatcher: WorkingTreeWatcher | undefined = options?.watchWorkingTrees
    ? new WorkingTreeWatcher({
        onSettled: async (root): Promise<void> => workingTreeOverlay.prewarm(root),
        accepts: workingTreeFileFilter,
        log: (message) => {
          pipelineLog.step({ component: "WorkingTreeWatcher" }, message);
        },
      })
    : undefined;
  // Likewise only the long-lived server keeps a change clock (bd
  // tea-rags-mcp-4qdj0): a tree it vouches for as unchanged is answered without
  // a `git status`. A one-shot CLI call measures, as before.
  const workingTreeChangeClock: WorkingTreeChangeClock | undefined = options?.watchWorkingTrees
    ? new WorkingTreeChangeClock({
        log: (message) => {
          pipelineLog.step({ component: "WorkingTreeChangeClock" }, message);
        },
      })
    : undefined;
  // The working tree's codegraph (bd tea-rags-mcp-xi2r9, WTO-7): built per
  // delta in a child process over a snapshot of the base graph, published
  // under `<appData>/working-tree/<collection>/graph/`. Constructed before the
  // overlay (its warm-up consumer), so the codegraph runtime is late-bound:
  // `wireCodegraph` builds the pool below, and its GraphFacade takes the
  // overlay. Like `projectIngestFactory` in the overlay, `codegraphContext` is
  // only read at request (or sweep) time, never during construction;
  // `undefined` = codegraph off. The child's heap ceiling is the enrichment
  // worker's: the tree build runs the same provider over a subset of the same
  // corpus. An explicit `0` (ceiling removed) maps to physical memory, since
  // the builder needs a positive one.
  const enrichmentWorkerHeapMb = defaultEnrichmentWorkerMemoryLimitMb();
  const workingTreeGraphCache = new WorkingTreeGraphCache({
    rootDir: join(config.paths.appData, "working-tree"),
    writer: workingTreeWriter,
    codegraph: (): WorkingTreeGraphCodegraphRuntime | undefined => codegraphContext()?.workingTreeGraphRuntime,
    resolveActiveCollection,
    builder: new WorkingTreeGraphProcessBuilder(),
    budget: {
      timeoutMs: WORKING_TREE_GRAPH_BUILD_TIMEOUT_MS,
      heapLimitMb: enrichmentWorkerHeapMb > 0 ? enrichmentWorkerHeapMb : Math.floor(totalmem() / 1024 / 1024),
    },
  });
  // Parsed once per distinct resolved env, like `ProjectIngestFactory`'s facades.
  const gitSignalConfigByEnv = new Map<string, WorkingTreeGitSignalConfig>();
  const workingTreeGitSignalConfigFor = (env: Record<string, string>): WorkingTreeGitSignalConfig => {
    const key = JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1)));
    let resolved = gitSignalConfigByEnv.get(key);
    if (!resolved) {
      resolved = workingTreeGitSignalConfigOf(parseAppConfigZod(env));
      gitSignalConfigByEnv.set(key, resolved);
    }
    return resolved;
  };
  // The base index's chunker config: its project's registry env replayed
  // over the server's (`ProjectIngestFactory#forPath`, built below and only
  // read at request time), with the size its embedding model derives.
  const resolveWorkingTreeChunkerConfig = async (tree: WorkingTree) => {
    const facade = await projectIngestFactory().forPath(tree.baseIndex.root ?? tree.root);
    return facade.resolveChunkerConfig(tree.baseIndex.collectionName);
  };
  // One overlay per process (bd tea-rags-mcp-xi2r9): its delta reader caches per
  // tree, and every read surface — explore, graph, trace_path — shares it.
  const workingTreeOverlay = new WorkingTreeOverlay({
    registry: collectionRegistry,
    deltaReader: createWorkingTreeDeltaReader(workingTreeChangeClock ? { changeClock: workingTreeChangeClock } : {}),
    createFileFilter: workingTreeFileFilter,
    // A sub-collection's view holds only the changed files its route admits (bd a9b3).
    collectionRoute: createWorkingTreeCollectionRoute(collectionRegistry, readDeclaredCollections),
    createPathExclusionReader: createWorkingTreePathExclusionReader(config.ingestCode),
    // Only AST-chunked changed files are re-read; the rest answer from the index.
    admitsToDelta: createWorkingTreeDeltaAdmission(),
    warmer: workingTreeDeltaWarmer,
    ...(workingTreeWatcher ? { watcher: workingTreeWatcher } : {}),
    deltaChunks: {
      layer: workingTreeChunkLayer,
      resolveChunkerConfig: resolveWorkingTreeChunkerConfig,
    },
    treeFiles: workingTreeContentHashes,
    // WTO-7: a non-empty delta warms the tree graph at view time; graph tools
    // and the delta rows' codegraph signals read it through the view.
    treeGraph: workingTreeGraphCache,
    // WTO-6/7: delta rows inherit git from the base points and take codegraph
    // from the tree graph. The pool is late-bound like the cache's runtime.
    deltaSignals: createWorkingTreeDeltaSignalSource({
      graphFiles: () => codegraphContext()?.pool,
      // bd tea-rags-mcp-39xca.20: each payload signal's tree dependence and the
      // owning trajectories' line-count formulas — this build's full registry,
      // since a delta row inherits whatever its base index carries.
      signalTreeRecompute: fullRegistryPayloadSignalTreeRecompute(),
      // D12: what no base point answers — `git.file` of a file the base never
      // chunked, `git.chunk` of a symbol it never held — comes from the git
      // trajectory's own computation, configured as ingest's; absent when git
      // enrichment is off.
      ...(config.trajectoryIngest.enableGitMetadata
        ? {
            gitSignals: createWorkingTreeGitSignalSource({
              // Live G2: computed blocks outlive the process, keyed by HEAD,
              // content, this build and the signal config; swept with the chunk store.
              store: workingTreeGitSignalStore,
              builderVersion: pkg.version,
              ...workingTreeGitSignalConfigOf(zodConfig),
              // Round-4 P1: each index's own config — its project's registry env
              // replayed over the server's, as an index run of it resolves
              // (`ProjectIngestFactory#envForPath`, built below, read at request time).
              configFor: (indexRoot) => workingTreeGitSignalConfigFor(projectIngestFactory().envForPath(indexRoot)),
            }),
          }
        : {}),
    }),
    // The touched files' base points, read per path and cached per index
    // revision and touched set; each view reads them once and shares the read
    // between hybrid's exclusion and the delta signals (bd tea-rags-mcp-xi2r9).
    touchedBasePoints: new WorkingTreeTouchedBasePoints(infra.qdrant, { store: workingTreeBasePointStore }),
    // WTO-5: delta rows ranked by their own vectors. A view that changed files
    // warms them at view time — a base point's stored vector for byte-identical
    // content, then the chunk store (vectors beside the rows, same retention),
    // then the provider the queries embed with — the base index's registry
    // model (bd tea-rags-mcp-b91f5), which its model guard holds it to.
    denseVectors: new WorkingTreeDenseVectorSource({
      embeddings: infra.embeddings,
      embeddingsForCollection: async (collectionName) =>
        (await collectionEmbeddings.forCollection(collectionName)).embeddings,
      qdrant: infra.qdrant,
      store: workingTreeChunkStore,
    }),
  });
  return {
    workingTreeWriter,
    workingTreeChunkLayer,
    workingTreeDeltaWarmer,
    workingTreeWatcher,
    workingTreeChangeClock,
    workingTreeGraphCache,
    workingTreeOverlay,
    workingTreeFileFilter,
    readWorkingTreeFileChunks: async (tree, relPaths) => {
      const read = await workingTreeChunkLayer.chunk(
        tree.root,
        relPaths,
        await resolveWorkingTreeChunkerConfig(tree),
        tree.baseIndex.collectionName,
      );
      return read.rowsByPath ?? new Map();
    },
    stopWorkingTreeChunkSweep,
    stopWorkingTreeGitSignalSweep,
    stopWorkingTreeBasePointSweep,
  };
}

/** The codegraph-backed read ops that need the explore reranker, not the explore facade. */
interface CodegraphOpsSection {
  tracePathOps: TracePathOps | undefined;
  ontologyReportOps: OntologyReportOps | undefined;
  docDriftQuery: DocDriftQuery | undefined;
}

/**
 * Build the codegraph read ops that exist only when codegraph is wired:
 * `trace_path` and `get_ontology_report`. Absent ops leave their App methods on
 * the empty-result fallback.
 */
function createCodegraphOpsSection(deps: {
  codegraphContext: CodegraphContext | undefined;
  infra: InfraContext;
  composition: CompositionContext;
  collectionRegistry: CollectionRegistry;
  resolveActiveCollection: ResolveActiveCollection;
  workingTreeOverlay: WorkingTreeOverlay;
  indexExists: (collectionName: string) => Promise<boolean>;
  historyAnchor: IndexHistoryAnchorResolver;
  docSectionSplitter: DocSectionSplitter | undefined;
}): CodegraphOpsSection {
  const {
    codegraphContext,
    infra,
    composition,
    collectionRegistry,
    resolveActiveCollection,
    workingTreeOverlay,
    indexExists,
    historyAnchor,
    docSectionSplitter,
  } = deps;
  // TracePathOps bridges the codegraph adjacency (DuckDB pool) and the explore
  // reranker. It is built here — not inside wireCodegraph — because `reranker`
  // only exists after wireComposition runs (which itself consumes the codegraph
  // deps). Guarded on codegraphContext so it mirrors graphFacade's optionality:
  // present only when codegraph is wired, omitted (→ App.tracePath empty-result
  // fallback) when disabled. GraphFacade stays untouched; App.tracePath delegates
  // straight to this ops, like createCollection→CollectionOps.
  const tracePathOps = codegraphContext
    ? new TracePathOps({
        pool: codegraphContext.pool,
        qdrant: infra.qdrant,
        reranker: composition.reranker,
        collectionRegistry,
        resolveActiveCollection,
        workingTreeOverlay,
        indexExists,
        historyAnchor,
        rustcDriverPresence,
      })
    : undefined;

  // get_ontology_report (bd tea-rags-mcp-4p3sb.20): reads cg_identifiers through
  // the codegraph pool, so it exists only when codegraph is wired — omitted
  // (→ App.getOntologyReport empty-result fallback) when disabled.
  const ontologyReportOps = codegraphContext
    ? new OntologyReportOps({
        pool: codegraphContext.pool,
        collectionRegistry,
        resolveActiveCollection,
        languages: ontologyLanguageProfiles(),
        // Reads the tree graph's identifiers and carries the marker (bd tea-rags-mcp-xi2r9, D9).
        workingTreeOverlay,
        indexExists,
      })
    : undefined;
  // review_docs / acknowledge_doc_sections (bd tea-rags-mcp-ltqx3): the stored
  // doc drift lives in the codegraph DB, so the query exists only when it is wired.
  const docDriftQuery = codegraphContext
    ? new DocDriftQuery({
        pool: codegraphContext.pool,
        collectionRegistry,
        resolveActiveCollection,
        indexExists,
        docDriftIgnoreLookup: createDocDriftIgnoreLookup(collectionRegistry),
        // An acknowledgement stamps a target the tree changed with the tree's
        // hash (bd tea-rags-mcp-31pvm): the overlay review_changes reads, and
        // the extraction trio the index path walks files with.
        readDocTargetTree: workingTreeDocTargetTree(
          workingTreeOverlay,
          {
            languageFactory: composition.languageFactory,
            collectSymbols,
            composer: new DefaultSymbolIdComposer(),
          },
          // A build-regenerated file reads its committed text (bd tea-rags-mcp-rjoki).
          { generatedPaths: readLinguistGeneratedPaths, readCommittedText: readHeadFileText },
        ),
        ...(docSectionSplitter === undefined ? {} : { docSectionSplitter }),
      })
    : undefined;
  return { tracePathOps, ontologyReportOps, docDriftQuery };
}

/**
 * Build the one process-scoped `IndexDriftReporter` over every drift axis —
 * payload keys, stats contract, language and trajectory versions, indexing env,
 * commit.
 */
function createIndexDriftReporter(deps: {
  config: AppConfig;
  zodConfig: ReturnType<typeof getZodConfig>;
  collectionRegistry: CollectionRegistry;
  statsCache: StatsCache;
  composition: CompositionContext;
  languageVersionDriftMonitor: LanguageVersionDriftMonitor;
}): IndexDriftReporter {
  const { config, zodConfig, collectionRegistry, statsCache, composition, languageVersionDriftMonitor } = deps;
  // Attribution first, key list derived from it — the two must describe the
  // same set, or the drift hint would recommend a recompute for a key that
  // recompute never populates. `navigation` is written by the chunker, so it
  // has no trajectory and is not recomputable.
  const payloadKeyOwners: PayloadKeyOwner[] = [
    ...composition.registry.getPayloadKeyOwners(),
    { key: "navigation", recomputable: false },
  ];
  // A collection indexed without codegraph is not missing the codegraph keys
  // this process declares under the default-on flag.
  const schemaDriftMonitor = new SchemaDriftMonitor(
    statsCache,
    payloadKeyOwners.map((o) => o.key),
    payloadKeyOwners,
    disabledTrajectoryFamiliesResolver(collectionRegistry, process.env),
  );
  // A payload key can be present and still be measured wrong: this axis asks
  // whether the stats file's SAMPLE still answers the question the descriptors
  // ask — same stats cache, different question — and it is the only axis whose
  // remedy is a plain incremental, because the repair is a migration over
  // payload already on disk.
  const statsContractDriftMonitor = new StatsContractDriftMonitor(statsCache, composition.allPayloadSignalDescriptors);
  // The same blindness one level over: a provider whose ALGORITHM changed
  // writes different values under the same keys (bd tea-rags-mcp-xi2r9). The
  // current side is the provider list the ingest slice enriches with, so a
  // process with the git trajectory off makes no git claim.
  const trajectoryVersionDriftMonitor = new TrajectoryVersionDriftMonitor(
    collectionRegistry,
    enrichmentAlgorithmVersions(activeEnrichmentProviders(composition.registry, config.trajectoryIngest)),
  );
  // Third axis: the indexing env. The resolver it takes builds what the NEXT
  // run on that collection would use, the way `ProjectIngestFactory#forPath`
  // builds it for a real run — so a finding means the outer env explicitly
  // overrides the stamp, not that a code default moved. It resolves under the
  // SAME ambient env role the ingest factory below is handed: were the two to
  // differ, a server's spawn env would be reported as overriding a stamp that no
  // index run of that server would actually override (tea-rags-mcp-o0qsw). The
  // third argument is THIS process's resolved env, built from the very config
  // the composition above was wired from: the two enable flags are compared
  // against that, since replay would restore a stamped flag and hide the flip
  // that explains a payload-key family going missing. It cannot vary per
  // collection, so it is built once, here.
  const envDriftMonitor = new EnvDriftMonitor(
    collectionRegistry,
    // Live, like every read path (bd tea-rags-mcp-fl2q.1.5), with the project
    // config of the collection's root: its declared embedding identity is the
    // one env-axis claim a process env can never make.
    (stored, collectionName) =>
      buildEffectiveIndexEnvSnapshot(stored, collectionName, process.env, () => {
        const entry = collectionRegistry.get(collectionName);
        return entry ? projectConfigForEntry(entry, new ProjectConfigDir(entry.path).readEnv()) : undefined;
      }),
    buildRunningIndexEnvSnapshot(zodConfig, resolveDomainEnvCodeDefaults()),
  );
  // One reporter over every axis, built HERE — ahead of the ingest slice —
  // because every index run has to re-arm the collection it just rewrote, and
  // the slice is what carries the reporter down to IndexingOps. Process-scoped
  // like the slice's other shared handles: consumption is "has THIS server
  // already said it", so a per-project instance would warn once per project
  // facade instead of once per collection.
  // The corpus axis: the other two ask whether the BUILD moved, this one asks
  // whether the repository did — `CollectionEntry.git` (stamped at finalize)
  // against live HEAD, read from `.git` files with no git spawn.
  const commitDriftMonitor = new CommitDriftMonitor(collectionRegistry);
  // The third argument is the path rule a SEARCH resolves by — registry entry
  // first, path hash only for a path nothing claims (waj6k). The reporter is a
  // domain module and may not reach the api layer for it, and deriving the hash
  // itself sent a relocated project's report to a collection nobody queries.
  const driftReporter = new IndexDriftReporter(
    [
      schemaDriftMonitor,
      statsContractDriftMonitor,
      languageVersionDriftMonitor,
      trajectoryVersionDriftMonitor,
      envDriftMonitor,
      commitDriftMonitor,
    ],
    // A sub-collection child has no alias: its remedy names the parent's plus
    // `--collection <childName>` (bd tea-rags-mcp-glhrl).
    (collectionName) => {
      const entry = collectionRegistry.get(collectionName);
      return entry ? registryEntryAddressOf(entry, (name) => collectionRegistry.get(name)) : undefined;
    },
    createPathCollectionResolver(collectionRegistry),
  );
  return driftReporter;
}

/** The ingest side of the app: the process slice, the per-project factory, and the registry/worktree ops. */
interface IngestSection {
  ingest: IngestFacade;
  projectIngestFactory: ProjectIngestFactory;
  projectRegistryOps: ProjectRegistryOps;
  worktreeOps: WorktreeOps;
}

/**
 * Build the ingest side: the process-scoped enrichment executor and footprint
 * factory, the server's own ingest slice, the per-project ingest factory over
 * it, and the project registry and worktree ops.
 */
async function createIngestSection(deps: {
  config: AppConfig;
  zodConfig: ReturnType<typeof getZodConfig>;
  infra: InfraContext;
  collectionRegistry: CollectionRegistry;
  collectionEmbeddings: RegistryCollectionEmbeddingsResolver;
  statsCache: StatsCache;
  composition: CompositionContext;
  driftReporter: IndexDriftReporter;
  codegraphContext: CodegraphContext | undefined;
}): Promise<IngestSection> {
  const {
    config,
    zodConfig,
    infra,
    collectionRegistry,
    collectionEmbeddings,
    statsCache,
    composition,
    driftReporter,
    codegraphContext,
  } = deps;

  // Phase 2 of unified-enrichment-worker-pool plan. Production runs through
  // the worker-pool executor unconditionally so heavy trajectory work (git
  // blame, codegraph extraction) doesn't starve the embedding event loop.
  // `InlineEnrichmentExecutor` is the internal test seam — integration tests
  // construct IngestFacade directly with their own executor in deps when they
  // need to skip the worker spawn. Worker entry path resolves relative to the
  // compiled bootstrap module so both the npm-linked global install and the
  // local dev path work.
  //
  // PROCESS-SCOPED on purpose: one pool is shared by every project's ingest
  // slice rather than rebuilt per project. Provider instances and their
  // serializable config travel per dispatch, so per-project provider settings
  // still reach the worker — only the thread COUNT is fixed at the server's own
  // INGEST_TUNE_ENRICHMENT_POOL_SIZE. That count is a CEILING, not an
  // allocation: threads are spawned on first dispatch and the pass-1 fan-out
  // takes only as many as the run's file count earns at
  // INGEST_TUNE_ENRICHMENT_FILES_PER_THREAD.
  const enrichmentExecutor = new WorkerPoolEnrichmentExecutor(
    zodConfig.ingest.tune.enrichmentPoolSize,
    join(dirname(fileURLToPath(import.meta.url)), "../core/domains/ingest/pipeline/enrichment/infra/worker.js"),
    zodConfig.ingest.tune.enrichmentFilesPerThread,
  );

  // Per-collection footprint (domains/maintenance): the artifacts a worktree
  // clone copies, which is also what seeds a first index from a sibling working
  // tree (bd tea-rags-mcp-k8gac) — so it is built ahead of the ingest slice.
  // Reuses the live codegraph pool when enabled; falls back to a throwaway pool
  // (codegraph artifact is a no-op when codegraphEnabled is false) so the
  // footprint factory always has a pool to delegate to.
  // The residual pass opens its verdict store under the codegraph root, so its removal resolves the same root.
  const residualVerdictRootDir = zodConfig.codegraph
    ? resolveCodegraphRootDir(zodConfig.codegraph, config.paths.appData)
    : config.paths.appData;
  const footprintPool =
    codegraphContext?.pool ??
    new GraphDbClientPool({
      rootDir: config.paths.appData,
      symbolTableFactory: () => new InMemoryGlobalSymbolTable(),
      applyMigrations: createDatabaseMigrationApplier(),
    });
  const footprintFactory = new CollectionFootprintFactory({
    qdrant: infra.qdrant,
    pool: footprintPool,
    statsCache,
    snapshotBaseDir: config.paths.snapshots,
    // Wire the ingest-owned per-collection stores into the footprint via DIP —
    // the footprint domain depends only on the contracts interfaces, never ingest.
    snapshotStoreFactory: (baseDir, logicalName) => new ShardedSnapshotManager(baseDir, logicalName),
    quarantineStoreFactory: (baseDir, logicalName) => new QuarantineStore(baseDir, logicalName),
    skippedFileStoreFactory: (baseDir, logicalName) => new SkippedFileStore(baseDir, logicalName),
    indexingLockStoreFactory: (baseDir, logicalName) => ({
      removeIfStale: async () => new CollectionIndexingLock({ lockDir: baseDir }).removeIfStale(logicalName),
    }),
    residualVerdictFile: (logicalName) => ResidualVerdictStore.pathFor(residualVerdictRootDir, logicalName),
    recipeMissFile: (logicalName) => RecipeMissStore.pathFor(config.paths.snapshots, logicalName),
  });

  const ingestSlice: IngestSliceDeps = {
    qdrant: infra.qdrant,
    embeddings: infra.embeddings,
    modelGuard: infra.modelGuard,
    // The binding search embeds with (bd tea-rags-mcp-b91f5), name-only so a
    // status read never waits on provider preparation; no stamp → undefined.
    embeddingsForCollection: async (collectionName) =>
      collectionRegistry.get(collectionName)?.embeddingModel === undefined
        ? undefined
        : (await collectionEmbeddings.forCollection(collectionName, { embeds: false })).embeddings,
    embeddingStampFailure: (collectionName) => {
      const failure = collectionEmbeddings.readCollectionEmbeddingStampFailure(collectionName);
      return failure === undefined ? undefined : { message: failure.message, hint: failure.hint };
    },
    statsCache,
    collectionRegistry,
    snapshotDir: config.paths.snapshots,
    enrichmentExecutor,
    codegraphDeps: codegraphContext?.deps,
    codegraphPool: codegraphContext?.pool,
    indexRunDaemonGuard: codegraphContext?.indexRunDaemonGuard,
    ...(codegraphContext ? { residualVerdictRootDir } : {}),
    payloadSignals: composition.allPayloadSignalDescriptors,
    statsAccumulators: composition.allStatsAccumulators,
    reranker: composition.reranker,
    driftReporter,
    footprintFactory,
    // The saga `collections remove` runs, over this process's own pool, so a
    // cleared project's children leave nothing behind (bd tea-rags-mcp-bp46g.6).
    footprintPurger: new CollectionFootprintPurger({
      qdrant: infra.qdrant,
      footprintFactory,
      listCodegraphDbs: (base) => footprintPool.listCollectionGenerationNames(base),
      registry: collectionRegistry,
    }),
  };
  const ingest = await createIngestFacade(zodConfig, config, ingestSlice);

  // Per-project registry env at request scope. The server's process env is
  // fixed for its lifetime, so an index run can only pick up the target
  // project's recorded tuning through the facade it is handed — building it
  // from a per-request env MAP, never by writing process.env, so concurrent
  // runs on different projects stay isolated (tea-rags-mcp-pmfm4).
  const projectIngestFactory = new ProjectIngestFactory({
    registry: collectionRegistry,
    projectConfigOf: (root) => new ProjectConfigDir(root).readEnv(),
    processIngest: ingest,
    buildIngest: async (env, collectionContentType): Promise<IngestFacade> => {
      const projectZodConfig = parseAppConfigZod(env);
      // The project's own embedding identity too (bd tea-rags-mcp-b91f5): a
      // project whose stamp names another model than this server's indexes
      // with that model, guarded against it, instead of being refused.
      const embedding = await collectionEmbeddings.forEmbeddingConfigWithProviderChoice(projectZodConfig.embedding);
      const appConfig = buildAppConfig(projectZodConfig);
      const collectionAppConfig = collectionContentType
        ? { ...appConfig, ingestCode: { ...appConfig.ingestCode, collectionContentType } }
        : appConfig;
      return await createIngestFacade(projectZodConfig, collectionAppConfig, { ...ingestSlice, ...embedding });
    },
  });
  const projectRegistryOps = new ProjectRegistryOps({
    registry: collectionRegistry,
    qdrant: infra.qdrant,
    embeddings: infra.embeddings,
    snapshotDir: config.paths.snapshots,
    readDistributions: (collectionName) =>
      new StatsCache(config.paths.snapshots).load(collectionName)?.distributions ?? null,
    declaredCollectionsOf: readDeclaredCollections,
  });
  const worktreeProvisioner = new WorktreeProvisioner({
    registry: collectionRegistry,
    qdrant: infra.qdrant,
    footprint: footprintFactory,
    dataDir: config.paths.appData,
  });
  const worktreeOps = new WorktreeOps(worktreeProvisioner);
  return { ingest, projectIngestFactory, projectRegistryOps, worktreeOps };
}

/** The explore side of the app: the facade and the codegraph ops that run through it. */
interface ExploreSection {
  explore: ExploreFacade;
  namingLexiconOps: NamingLexiconOps | undefined;
  reviewFacade: ReviewFacade | undefined;
}

/**
 * Build the explore facade, then the naming lexicon and the diff-scoped review
 * that run their concept step through it (both only when codegraph is wired).
 */
function createExploreSection(deps: {
  zodConfig: ReturnType<typeof getZodConfig>;
  infra: InfraContext;
  collectionRegistry: CollectionRegistry;
  resolveActiveCollection: ResolveActiveCollection;
  collectionEmbeddings: RegistryCollectionEmbeddingsResolver;
  statsCache: StatsCache;
  composition: CompositionContext;
  essentialTrajectoryFields: ReturnType<CompositionContext["registry"]["getEssentialPayloadKeys"]>;
  codegraphContext: CodegraphContext | undefined;
  projectIngestFactory: ProjectIngestFactory;
  workingTreeOverlay: WorkingTreeOverlay;
  readWorkingTreeFileChunks: WorkingTreeSection["readWorkingTreeFileChunks"];
  workingTreeFileFilter: WorkingTreeSection["workingTreeFileFilter"];
  historyAnchor: IndexHistoryAnchorResolver;
  indexExists: (collectionName: string) => Promise<boolean>;
  readTreeDependencyScopes: (root: string) => DeclaredDependencyScopes;
  requestFileFacts: RequestScopedFileFactsReader;
}): ExploreSection {
  const {
    zodConfig,
    infra,
    collectionRegistry,
    resolveActiveCollection,
    collectionEmbeddings,
    statsCache,
    composition,
    essentialTrajectoryFields,
    codegraphContext,
    projectIngestFactory,
    workingTreeOverlay,
    readWorkingTreeFileChunks,
    workingTreeFileFilter,
    historyAnchor,
    indexExists,
    readTreeDependencyScopes,
    requestFileFacts,
  } = deps;
  const explore = new ExploreFacade({
    qdrant: infra.qdrant,
    embeddings: infra.embeddings,
    reranker: composition.reranker,
    registry: composition.registry,
    collectionRegistry,
    // federated search over a project group (bd tea-rags-mcp-a9b3)
    projectGroups: collectionRegistry,
    // `*` skips registered children the collections config no longer declares or disables (bd tea-rags-mcp-bp46g.7, qcd28).
    declaredCollectionsOf: readDeclaredCollections,
    statsCache,
    payloadSignals: composition.allPayloadSignalDescriptors,
    essentialKeys: essentialTrajectoryFields,
    modelGuard: infra.modelGuard,
    collectionEmbeddings,
    chunkResolver: createSymbolChunkResolver(codegraphContext?.graphFacade),
    visibilityResolver: createSymbolVisibilityResolver(codegraphContext?.graphFacade),
    containerAncestorResolver: createContainerAncestorResolver(codegraphContext?.graphFacade),
    signalFloors: composition.signalFloors,
    // The frame of `get_index_metrics`' enrichment health: the providers the
    // composition runs, not the ones the last run happened to touch
    // (bd tea-rags-mcp-x2u65), and the PROJECT's composition, not this server's.
    // ExploreFacade is built once, here, but the ingest slice is per project
    // (`createIngestFacade` re-runs `wireComposition` per registry env), so the
    // frame is resolved per request from the same `ProjectIngestFactory#forPath`
    // slice `App.getIndexStatus` reads. A project whose registry env disables
    // git then has no git row on either surface (bd tea-rags-mcp-uebug).
    enrichmentHealthFrameForPath: async (path) => (await projectIngestFactory.forPath(path)).enrichmentProviderKeys,
    workingTreeOverlay,
    historyAnchor,
    // find_symbol `contains:` — absent matcher refuses it (bd tea-rags-mcp-d0z7b.6).
    literalMatcher: new GitGrepLiteralMatcher(),
    // A contains hit belongs to the one collection whose route admits its path (bd tea-rags-mcp-vuv1h).
    collectionRoute: createWorkingTreeCollectionRoute(collectionRegistry, readDeclaredCollections),
  });
  // NamingLexiconOps (bd tea-rags-mcp-4p3sb.12) reads cg_identifiers through the
  // same pool as TracePathOps, under the same codegraphContext guard, and runs
  // its concept step through the explore facade — so it is built only once
  // `explore` exists. Absent → App.getNamingLexicon answers empty.
  const namingLexiconOps = codegraphContext
    ? new NamingLexiconOps({
        pool: codegraphContext.pool,
        collectionRegistry,
        resolveActiveCollection,
        explore,
        namingConventions: composition.namingConventions,
        // The ontology report's profiles: a draft named generically there carries `genericName`.
        ontologyLanguages: ontologyLanguageProfiles(),
        // Diff mode (bd tea-rags-mcp-fdef2): changed files walked in memory by the same languages.
        extractDeclarations: createNamingReviewExtractor(composition.languageFactory),
        // Type drafts (bd tea-rags-mcp-433d2): head words embedded to align a synonym head.
        embeddings: infra.embeddings,
        projectTermsOf: readProjectTerms,
        // Every read answer carries the `workingTree` marker (bd tea-rags-mcp-xi2r9).
        workingTreeOverlay,
        indexExists,
      })
    : undefined;
  // The diff-scoped review (bd tea-rags-mcp-89k7k.1.4): built beside the
  // lexicon so its naming section SHARES that instance — one wiring, not a
  // second lexicon. The cohesion window is the temporal walk's own (the git
  // trajectory's chunkMaxAgeMonths — the same number wireCodegraph hands the
  // temporal co-change config). Absent → App.reviewChanges answers the
  // not-built envelope.
  //
  // The maintenance readings and the indexed-file imports both reduce every
  // payload point to one row per file, so a review reads them from ONE scroll
  // (bd tea-rags-mcp-i2zr8): the reader shares a scan per collection while a request
  // window (review or architecture report) is open and drops it when it ends.
  const reviewChangesOps =
    codegraphContext && namingLexiconOps
      ? new ReviewChangesOps({
          pool: codegraphContext.pool,
          collectionRegistry,
          resolveActiveCollection,
          lexiconOps: namingLexiconOps,
          // The `architecture` section's working-tree walks run on the same
          // extraction trio the naming review extractor and the index path
          // use (languageFactory + collectSymbols + composer), so walk
          // semantics cannot drift between them.
          reviewEdgeExtraction: {
            languageFactory: composition.languageFactory,
            collectSymbols,
            // A fresh composer, the same choice `createNamingReviewExtractor`
            // makes: the mapper is stateless, and this wiring sits outside
            // `wireCodegraph`'s single-instance scope.
            composer: new DefaultSymbolIdComposer(),
            // The files the index leaves out answer no import in a review either (bd tea-rags-mcp-d9z2r).
            exclusion: codegraphContext.deps.exclusion,
          },
          windowMonths: zodConfig.trajectoryGit.chunkMaxAgeMonths,
          workingTreeOverlay,
          // incompleteChange reads the touched tests' subjects and imports from
          // the reviewed tree — the overlay's own chunk layer (bd
          // tea-rags-mcp-89k7k.34).
          readTreeChunks: readWorkingTreeFileChunks,
          // A `files`-less review admits untracked paths by the ingest rule the
          // overlay measures the tree with (bd tea-rags-mcp-9f0yn.10).
          createFileFilter: workingTreeFileFilter,
          indexExists,
          // The architecture section's asset-import rescue reads the SAME
          // payload specifiers the whole-repo report's second silent-coupling
          // pass reads (bd tea-rags-mcp-2wsnt) — one reader, two consumers.
          readImportSpecifiers: async (collectionName, relPaths) =>
            readPayloadImportSpecifiers(infra.qdrant, collectionName, relPaths),
          // The architecture section ranks its findings by the SAME
          // maintenance readings the whole-repo report ranks by (bd
          // tea-rags-mcp-r8hme.20).
          readFileMaintenanceSignals: async (collectionName) =>
            requestFileFacts.readFileMaintenanceSignals(collectionName),
          // Test support is excluded from the production graph through the
          // SAME indexed-file import read the whole-repo report uses (bd
          // tea-rags-mcp-89k7k.35.3).
          readIndexedFileImports: async (collectionName) => requestFileFacts.readIndexedFileImports(collectionName),
          readDeclaredTestDependencies: readTreeDependencyScopes,
          readTreeFileText,
          // Each changed file is judged against the collection whose route
          // admits it — the overlay's and contains drill's route (bd tea-rags-mcp-bp46g.1).
          collectionRoute: createWorkingTreeCollectionRoute(collectionRegistry, readDeclaredCollections),
          // ...except a child collections.yml no longer declares: indexing
          // routes its files to main, so the review does (bd tea-rags-mcp-8q6st).
          declaredCollectionsOf: readDeclaredCollections,
          // docReferences re-extracts a changed doc with the section boundaries
          // the index stored: the production markdown chunker at the ingest
          // chunk size (bd tea-rags-mcp-kv08a).
          docSectionSplitter: new MarkdownDocSectionSplitter({ maxChunkSize: zodConfig.ingest.chunkSize }),
          // ...and checks a missed link target on disk, as the hook does.
          treePathExists,
          // ...and judges a dead inline path by git history, as the hook does (bd tea-rags-mcp-ze483).
          docHistory: openGitDocHistory,
          // ...and a cited env name by the tree's tracked text (bd tea-rags-mcp-rgogz).
          trackedEnvNames: gitTrackedEnvNames,
          // ...and lists no doc the project's docDrift.ignore declares.
          docDriftIgnoreLookup: createDocDriftIgnoreLookup(collectionRegistry),
          // recipeTriggers finds the project's recipes collections by the tree's
          // own declarations and reads their payloads, with no embedding.
          collectionDeclarationsOf: readCollectionDeclarations,
          readRecipes: async (collectionName) => readPayloadRecipes(infra.qdrant, collectionName),
          // The reviewed tree's own boundaries.yml, the same read the report judges by (bd tea-rags-mcp-r8hme.55).
          readBoundaryPolicy,
          // ...and the generated linter files that no longer match it: a byte comparison that never runs the linter.
          staleGeneratedFiles: async (root, policy) => new BoundaryLinterOps().staleGeneratedFiles(root, policy),
        })
      : undefined;
  const reviewFacade = reviewChangesOps
    ? new ReviewFacade({
        ops: {
          reviewChanges: async (request) =>
            requestFileFacts.withinRequest(async () => reviewChangesOps.reviewChanges(request)),
        },
      })
    : undefined;
  return { explore, namingLexiconOps, reviewFacade };
}

/** Build `AppContext#cleanup`: the idempotent, best-effort release of every process-held resource. */
function createAppContextCleanup(deps: {
  infra: InfraContext;
  codegraphContext: CodegraphContext | undefined;
  registryWatchStop: () => void;
  workingTreeWriter: ReturnType<typeof createWorkingTreeFileWriter>;
  workingTreeChunkLayer: ReturnType<typeof createWorkingTreeChunkLayer>;
  workingTreeDeltaWarmer: WorkingTreeDeltaWarmer;
  workingTreeWatcher: WorkingTreeWatcher | undefined;
  workingTreeChangeClock: WorkingTreeChangeClock | undefined;
  workingTreeGraphCache: WorkingTreeGraphCache;
  stopWorkingTreeChunkSweep: ReturnType<typeof scheduleWorkingTreeChunkSweep>;
  stopWorkingTreeGitSignalSweep: ReturnType<typeof scheduleWorkingTreeGitSignalSweep>;
  stopWorkingTreeBasePointSweep: ReturnType<typeof scheduleWorkingTreeBasePointSweep>;
  stopWorkingTreeGraphSweep: ReturnType<typeof scheduleWorkingTreeGraphSweep>;
}): () => Promise<void> {
  const {
    infra,
    codegraphContext,
    registryWatchStop,
    workingTreeWriter,
    workingTreeChunkLayer,
    workingTreeDeltaWarmer,
    workingTreeWatcher,
    workingTreeChangeClock,
    workingTreeGraphCache,
    stopWorkingTreeChunkSweep,
    stopWorkingTreeGitSignalSweep,
    stopWorkingTreeBasePointSweep,
    stopWorkingTreeGraphSweep,
  } = deps;
  // Idempotent: under stdio both the signal listeners and the stdin-close
  // shutdown reach it (bd tea-rags-mcp-e6cpu); resources release once, and
  // every caller gets the one release. The releases run synchronously on the
  // first call; the returned promise settles once the working-tree stores'
  // writes in flight have landed (bd tea-rags-mcp-xi2r9, B1) — the flush point
  // a caller that exits next (`tea-rags call`, stdio shutdown) awaits.
  let released: Promise<void> | undefined;
  const cleanup = async (): Promise<void> => {
    if (released) return released;
    // First: from here on the stores write nothing new, and the promise
    // settles once the writes in flight have landed. Never rejects.
    released = workingTreeWriter.close();
    try {
      releaseResources();
    } catch (error) {
      // Best-effort, and it never rejects: callers fire it from signal
      // listeners and exit paths that have nobody to hand a rejection to.
      console.error("[tea-rags] cleanup failed:", error);
    }
    return released;
  };
  const releaseResources = (): void => {
    registryWatchStop();
    stopWorkingTreeChunkSweep();
    stopWorkingTreeGitSignalSweep();
    stopWorkingTreeBasePointSweep();
    stopWorkingTreeGraphSweep();
    // Shutdown abandons in-flight tree-graph builds: kill the children, drop
    // this process's staging dirs (bd tea-rags-mcp-xi2r9, D6). The cache also
    // holds an exit hook while a build runs, for processes that never call this.
    workingTreeGraphCache.abandonInFlightBuilds();
    // Watcher first (no more prewarms), then the queue (no more batches), then the layer under it.
    workingTreeWatcher?.close();
    workingTreeChangeClock?.close();
    workingTreeDeltaWarmer.dispose();
    void workingTreeChunkLayer.dispose().catch(() => undefined);
    // In-process enrichment (MCP index_codebase, inline git trajectory) spawns
    // git as a direct child of THIS process; no parent-death guard reaches it,
    // so an interrupted run's git children are killed here (bd tea-rags-mcp-w26dc).
    reapGitChildProcesses();
    if ("terminate" in infra.embeddings && typeof infra.embeddings.terminate === "function") {
      void (infra.embeddings as { terminate: () => Promise<void> }).terminate();
    }
    if (infra.embeddedRelease) {
      infra.embeddedRelease();
    }
    // Close every per-collection DuckDB the pool opened. Fire-and-forget:
    // shutdown is best-effort and DuckDB releases the file lock when the
    // GC sweeps the instance even if we miss the explicit close.
    if (codegraphContext) {
      void codegraphContext.pool.closeAll().catch(() => undefined);
    }
  };
  return cleanup;
}

export function loadPrompts(config: AppConfig): PromptsConfig | null {
  if (!existsSync(config.promptsConfigFile)) return null;
  try {
    const promptsConfig = loadPromptsConfig(config.promptsConfigFile);
    console.error(`Loaded ${promptsConfig.prompts.length} prompts from ${config.promptsConfigFile}`);
    return promptsConfig;
  } catch (error) {
    console.error(`Failed to load prompts configuration from ${config.promptsConfigFile}:`, error);
    process.exit(1);
  }
}

/** Knobs on the one MCP server every entry point builds. */
export interface ConfiguredServerOptions {
  /**
   * Arm the auto-update trigger (hpg2) on search tools. Default `true` — a
   * long-lived server keeps its projects fresh. The one-shot `tea-rags call`
   * turns it off: a validation call from a worktree build must not spawn that
   * build as a detached reindex of the project it just queried
   * (bd tea-rags-mcp-8vy3o).
   */
  autoUpdate?: boolean;
  /**
   * What the `initialize` result carries as `instructions` (`MCP_SERVER_INSTRUCTIONS`).
   * Default `core`; `pointer` sends only the pointer line to `tea-rags://guide/core`.
   */
  instructionsMode?: ServerInstructionsMode;
  /** Register the hidden experimental `locate` tool (`EXPERIMENTAL_LOCATE_ENABLE`). Default off. */
  experimentalLocate?: boolean;
  /**
   * The server process cwd, when it means the client's project (bd
   * tea-rags-mcp-d0z7b.8): a stdio server is spawned by its client in the
   * project dir, `tea-rags call` runs in the shell's. Read tools called with no
   * `project` / `path` / `collection` are then addressed by it. Absent (HTTP —
   * the process cwd is unrelated to a remote client) = explicit addressing only.
   */
  ambientCwd?: string;
  /**
   * Whether the client shows the model a tool answer's text and hides its
   * `structuredContent` (ZCode does). Absent = read from the process environment —
   * a server ZCode spawns carries `ZCODE_APP_VERSION`. An in-process session passes
   * `false`: `tea-rags call` renders `structuredContent` itself.
   */
  clientHidesStructuredContent?: boolean;
}

export function createConfiguredServer(
  ctx: AppContext,
  promptsConfig: PromptsConfig | null,
  options: ConfiguredServerOptions = {},
): McpServer {
  // Empty core (rules not generated) -> no `instructions` field at all;
  // an oversized core is cut to a head + pointer to tea-rags://guide/core.
  const server = new McpServer(
    { name: pkg.name, version: pkg.version },
    { instructions: serverInstructions(AGENT_CONTEXT_CORE, undefined, options.instructionsMode) },
  );

  registerAllTools(server, {
    app: ctx.app,
    schemaBuilder: ctx.schemaBuilder,
    healthProbes: ctx.healthProbes,
    ...(options.experimentalLocate === true ? { experimentalLocate: true } : {}),
    ...(options.ambientCwd === undefined
      ? {}
      : { ambientWorkingTree: { cwd: options.ambientCwd, resolveIndexEntry: ctx.resolveIndexEntry } }),
    ...(options.clientHidesStructuredContent === undefined
      ? {}
      : { clientHidesStructuredContent: options.clientHidesStructuredContent }),
    // Auto-update trigger (hpg2): fires on search tools, spawns the detached
    // updater when the freshness verdict allows. Config lives in the registry.
    // The api-side resolvers are injected here (bd tea-rags-mcp-54xwd.3) —
    // bootstrap already imports them; the hint must not import the api barrel.
    ...(options.autoUpdate === false
      ? {}
      : { autoUpdate: buildMcpAutoUpdateTrigger({ resolveCollection, resolveDomainEnvCodeDefaults }) }),
  });
  registerAllResources(server, ctx.app);
  registerAllPrompts(server, promptsConfig);

  return server;
}

// ---------------------------------------------------------------------------
// createSymbolChunkResolver — adapts GraphFacade to the SymbolChunkResolver
// interface the explore domain consumes. bootstrap/ is the only layer allowed
// to bridge api/internal (GraphFacade) to the contracts/ interface. Returns
// undefined when codegraph is disabled, so the whole fallback degrades to
// today's behaviour end-to-end.
// ---------------------------------------------------------------------------

/**
 * `ingestCode` carrying the languages' own ignore contributions (Cargo's
 * `target/`, `cargo vendor` crates, …). The scanner owns no language, so every
 * scanner this root builds — ingest's walk and the working-tree admission —
 * receives them from here, and the two agree on what is indexed.
 */
function withLanguageIgnoreContributions(ingestCode: AppConfig["ingestCode"]): AppConfig["ingestCode"] {
  return { ...ingestCode, ignoreContributions: [languageIngestIgnoreContribution()] };
}

/**
 * The ingest admission rule for one working tree (bd tea-rags-mcp-xi2r9): the
 * same `FileScanner` ingest builds — extensions, built-in and project ignore
 * files, configured patterns — loaded at the tree's root, so the working-tree
 * delta never names a file an index run would not have indexed.
 */
export function createWorkingTreeFileFilter(
  ingestCode: AppConfig["ingestCode"],
): (root: string) => Promise<(relativePath: string) => boolean> {
  const { ignoreContributions } = withLanguageIgnoreContributions(ingestCode);
  return async (root) => {
    const scanner = new FileScanner({
      supportedExtensions: ingestCode.supportedExtensions,
      ignorePatterns: ingestCode.ignorePatterns,
      customIgnorePatterns: ingestCode.customIgnorePatterns,
      ignoreContributions,
    });
    await scanner.loadIgnorePatterns(root);
    return (relativePath) => scanner.accepts(relativePath);
  };
}

/**
 * Why ingest leaves a tree path out (bd tea-rags-mcp-d9w4o): the same scanner
 * configuration as {@link createWorkingTreeFileFilter}, asked
 * `FileScanner#exclusionOf` instead of `accepts`, so the `ignoredPath` answer
 * names the pattern the index run applied.
 */
export function createWorkingTreePathExclusionReader(
  ingestCode: AppConfig["ingestCode"],
): (root: string) => Promise<(relativePath: string, isDirectory: boolean) => { ignoreRule?: string } | undefined> {
  const { ignoreContributions } = withLanguageIgnoreContributions(ingestCode);
  return async (root) => {
    const scanner = new FileScanner({
      supportedExtensions: ingestCode.supportedExtensions,
      ignorePatterns: ingestCode.ignorePatterns,
      customIgnorePatterns: ingestCode.customIgnorePatterns,
      ignoreContributions,
    });
    await scanner.loadIgnorePatterns(root);
    return (relativePath, isDirectory) => scanner.exclusionOf(relativePath, isDirectory);
  };
}

/**
 * Working-tree delta admission: whether a changed file is re-read from the tree.
 * True exactly when ingest would chunk it with an AST-tier `full` chunker — the
 * language ingest detects for the path (`detectLanguage`) has a native
 * capability whose `ast.tier` is `"full"` (tree-sitter languages, Markdown).
 * Any other file (CharacterChunker: config, data, unknown extensions) is served
 * from the index. The capability map is read once, here.
 */
export function createWorkingTreeDeltaAdmission(): (relativePath: string) => boolean {
  const astFullLanguages = new Set(
    [...nativeLanguageCapabilities()]
      .filter(([, capability]) => capability.ast.tier === "full")
      .map(([language]) => language),
  );
  return (relativePath) => astFullLanguages.has(detectLanguage(relativePath));
}

/** Whether files of a path's language can have file edges: its codegraph capability is more than `none`. */
export function createFileEdgeAdmission(): (relativePath: string) => boolean {
  const walked = new Set(
    [...nativeLanguageCapabilities()]
      .filter(([, capability]) => capability.codegraph.tier !== "none")
      .map(([language]) => language),
  );
  return (relativePath) => walked.has(detectLanguage(relativePath));
}

export function createSymbolChunkResolver(graphFacade?: GraphFacade): SymbolChunkResolver | undefined {
  if (!graphFacade) return undefined;
  return {
    // The tree-graph reader rides along only for a working tree with a delta.
    resolveSymbolChunk: async (collectionName, symbolId, readTreeGraph) =>
      readTreeGraph
        ? graphFacade.resolveSymbolChunk({ collection: collectionName }, symbolId, readTreeGraph)
        : graphFacade.resolveSymbolChunk({ collection: collectionName }, symbolId),
    resolveSymbolChunks: async (collectionName, symbolIds, readTreeGraph) =>
      readTreeGraph
        ? graphFacade.resolveSymbolChunks({ collection: collectionName }, symbolIds, readTreeGraph)
        : graphFacade.resolveSymbolChunks({ collection: collectionName }, symbolIds),
    readTreeSymbolLineRanges: async (collectionName, relPaths, readTreeGraph) =>
      graphFacade.readTreeSymbolLineRanges({ collection: collectionName }, relPaths, readTreeGraph),
  };
}

/**
 * Same bridge for the find_symbol outline's declared-visibility read (bd
 * tea-rags-mcp-sqqkz). Undefined when codegraph is disabled → the outline
 * renders undecorated.
 */
export function createSymbolVisibilityResolver(graphFacade?: GraphFacade): SymbolVisibilityResolver | undefined {
  if (!graphFacade) return undefined;
  return {
    resolveSymbolVisibilities: async (collectionName, symbolIds, readTreeGraph) =>
      readTreeGraph
        ? graphFacade.getSymbolVisibilities({ collection: collectionName }, symbolIds, readTreeGraph)
        : graphFacade.getSymbolVisibilities({ collection: collectionName }, symbolIds),
  };
}

/**
 * Codegraph-backed seam for the direct ancestors on find_symbol class outlines
 * (bd tea-rags-mcp-82cot). Undefined when codegraph is disabled → the outline
 * lists no ancestor.
 */
export function createContainerAncestorResolver(graphFacade?: GraphFacade): ContainerAncestorResolver | undefined {
  if (!graphFacade) return undefined;
  return {
    resolveContainerAncestors: async (collectionName, symbolIds, readTreeGraph) =>
      readTreeGraph
        ? graphFacade.getContainerAncestors({ collection: collectionName }, symbolIds, readTreeGraph)
        : graphFacade.getContainerAncestors({ collection: collectionName }, symbolIds),
  };
}
