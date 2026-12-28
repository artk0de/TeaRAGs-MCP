/**
 * IndexingOps — orchestrates first-time index, incremental reindex, and
 * deprecated explicit reindex for IngestFacade.
 *
 * Extracted from IngestFacade to keep the facade thin: indexCodebase
 * branches on collection existence, runs recovery, backfills the
 * indexing marker with modelInfo, and refreshes collection stats. That
 * orchestration lives here; the facade only dispatches.
 */

import { getBuildFingerprint, readOnDiskBuildFingerprint } from "../../../adapters/duckdb/daemon/index.js";
import type { GraphDbClientPool } from "../../../adapters/duckdb/pool.js";
import type { EmbeddingProvider } from "../../../adapters/embeddings/base.js";
import { isProviderRecoveryWaitSpent } from "../../../adapters/embeddings/errors.js";
import { hashCollectionForPath, validatePath } from "../../../adapters/filesystem/path-canonicalization.js";
import type { StatsCache } from "../../../adapters/filesystem/stats-cache.js";
import type { QdrantManager } from "../../../adapters/qdrant/client.js";
import type { EmbeddingModelGuardPort } from "../../../adapters/qdrant/ports.js";
import { sampleVectors, scrollAllPoints } from "../../../adapters/qdrant/scroll.js";
import { INDEXING_METADATA_ID } from "../../../contracts/constants.js";
import { selectProviderKeys } from "../../../contracts/provider-selector.js";
import type { RustcDriverPresenceProbe, RustcDriverStatusRecord } from "../../../contracts/rustc-driver-status.js";
import type { CollectionAlias, PhysicalCollectionName } from "../../../contracts/types/collection-identity.js";
import type {
  IndexCollectionRun,
  SubCollectionDocReferenceRefreshOutcome,
} from "../../../contracts/types/collection-run.js";
import type { EmbeddingStampHealthReader } from "../../../contracts/types/embedding-stamp-health.js";
import type { LanguageCodeVersions } from "../../../contracts/types/language.js";
import type { LlamaServerPoolHealthReader } from "../../../contracts/types/llama-server-pool-health.js";
import type { DocDriftIgnoreLookup } from "../../../contracts/types/project-config.js";
import type { ChunkSetBumpScopes, RechunkFileSelector } from "../../../contracts/types/rechunk.js";
import type { CollectionEntry, CollectionRegistryPort } from "../../../contracts/types/registry.js";
import type { StatsAccumulatorDescriptor } from "../../../contracts/types/stats-accumulator.js";
import type { PayloadSignalDescriptor, ScoreBackground } from "../../../contracts/types/trajectory.js";
import type { WorktreeSeedReport } from "../../../contracts/types/worktree.js";
import type { RerankerPort } from "../../../domains/explore/index.js";
import {
  IndexingAlreadyInProgressError,
  IndexingProcessBuildStaleError,
  NotIndexedError,
} from "../../../domains/ingest/errors/index.js";
import {
  cleanupOrphanedVersions,
  computeCollectionStats,
  isCollectionIndexingInFlight,
  parseMarkerPayload,
  RecipeStatsBuilder,
  type CollectionIndexingLockPort,
  type HeldCollectionIndexingLockPort,
  type WorktreeSeedPending,
} from "../../../domains/ingest/infra/index.js";
import {
  resolvePhysicalCollection,
  type IndexPipeline,
  type ReindexPipeline,
} from "../../../domains/ingest/operations/index.js";
import {
  CODE_LANGUAGES,
  SELECTABLE_LANGUAGES,
} from "../../../domains/ingest/pipeline/chunker/language-config/index.js";
import type { CodegraphPayloadHealRunner } from "../../../domains/ingest/pipeline/enrichment/codegraph-payload-heal.js";
import type { EnrichmentCoordinator } from "../../../domains/ingest/pipeline/enrichment/coordinator.js";
import type { DeferredChunkRecoveryHandoff } from "../../../domains/ingest/pipeline/enrichment/recovery.js";
import {
  clearWorktreeSeedPending,
  markWorktreeSeedPending,
  readWorktreeSeedPending,
  readWorktreeSeedPendingOrThrow,
} from "../../../domains/ingest/pipeline/indexing-marker.js";
import { pipelineLog } from "../../../domains/ingest/pipeline/infra/debug-log/index.js";
import { StatusModule } from "../../../domains/ingest/pipeline/status-module.js";
import { SkippedFileStore } from "../../../domains/ingest/sync/index.js";
import { advanceChunkSetStamp } from "../../../domains/maintenance/drift/index.js";
import type { CollectionFootprintPurger } from "../../../domains/maintenance/footprint/index.js";
import { childEntriesOf } from "../../../domains/maintenance/registry/index.js";
import type { WorktreeSeedBuildIdentity } from "../../../domains/maintenance/worktree/index.js";
import {
  countUndocumentedEnvVariables,
  DOC_ARCHIVE_GLOBS,
  readUndocumentedEnvVariables,
} from "../../../domains/trajectory/codegraph/doc-references/index.js";
import type { ResidualCalibrationReport } from "../../../domains/trajectory/codegraph/residual/residual-calibration.js";
import type { ResidualPassMode, ResidualPassReport } from "../../../domains/trajectory/codegraph/residual/types.js";
import { isDebug } from "../../../primitives/diagnostics/index.js";
import { collectionAliasOfRegistryEntry } from "../../../primitives/ids/index.js";
import { computeScoreBackground } from "../../../primitives/math/index.js";
import type {
  ChangeStats,
  ChunkerConfig,
  EnrichmentProgressCallback,
  IndexOptions,
  IndexStats,
  IndexStatus,
  IngestCodeConfig,
  ProgressCallback,
} from "../../../types.js";
import { isEnrichmentRecompute, rechunkSelectorOf } from "../../public/dto/index.js";
import type { PathCollectionResolver } from "../collection-resolver.js";
import { assertRequestedLanguagesPresent } from "./language-presence-guard.js";
import { bindLanguagePresencePorts } from "./language-presence-ports.js";
import { skippedCalibrationReport, skippedResidualReport, type ResidualResolvePort } from "./residual-resolve-port.js";
import type { WorktreeSeedAttempt, WorktreeSeedOps, WorktreeSeedSourceRelease } from "./worktree-seed-ops.js";

/** The seed surface a run drives: the clone, then — over a seeded parent — its worktree provenance. */
export type WorktreeSeedPort = Pick<WorktreeSeedOps, "seed"> &
  Partial<Pick<WorktreeSeedOps, "recordWorktreeProvenance">>;

type ModelInfo = { model: string; contextLength: number; dimensions: number };

/** Conservative chars-per-token estimate (2 is safe for both code and prose). */
const CHARS_PER_TOKEN = 2;
/** Safety factor: use 80% of model context to leave room for breadcrumbs/overlap. */
const CONTEXT_SAFETY_FACTOR = 0.8;
/** Default attempts for the pre-indexing embedding health probe (overridden via config). */
const DEFAULT_HEALTH_CHECK_RETRY_ATTEMPTS = 3;
/** Default pause between health-probe attempts (ms) — yields the event loop. */
const DEFAULT_HEALTH_CHECK_RETRY_DELAY_MS = 250;

/**
 * Vectors sampled to estimate the collection's similarity scale. 1200 vectors
 * yield 600 disjoint pairs — enough for a stable mean and stddev, small enough
 * (≈ 3.7 MB at 768 dimensions) that the cost does not scale with index size.
 */
const SCORE_BACKGROUND_SAMPLE = 1200;

export interface IndexingOpsDeps {
  qdrant: QdrantManager;
  embeddings: EmbeddingProvider;
  /** Identity of the config `embeddings` was built from; see `RecipeStatsBuilder`. */
  embeddingIdentity?: string;
  config: IngestCodeConfig;
  indexing: IndexPipeline;
  reindex: ReindexPipeline;
  enrichment: EnrichmentCoordinator;
  snapshotDir: string;
  statsCache?: StatsCache;
  allPayloadSignals?: PayloadSignalDescriptor[];
  statsAccumulators?: readonly StatsAccumulatorDescriptor[];
  reranker?: RerankerPort;
  gitTimePeriods?: { fileMonths: number; chunkMonths: number };
  modelGuard?: EmbeddingModelGuardPort;
  /**
   * Per-collection DuckDB pool. When present, `clear` and force-reindex
   * paths drop the per-collection DuckDB file alongside the Qdrant
   * collection so codegraph state does not outlive its parent index.
   */
  codegraphPool?: GraphDbClientPool;
  /**
   * Footprint purge `clear` runs every sub-collection of the cleared project
   * through (bd tea-rags-mcp-bp46g.6) — the saga `collections remove` and
   * `projects unregister --purge` use, so a child leaves nothing behind.
   * Omitted (or no `childCollectionRegistry`) → `clear` drops the parent only.
   */
  childFootprintPurger?: Pick<CollectionFootprintPurger, "purge">;
  /** Where `clear` finds the cleared project's children and drops their entries. */
  childCollectionRegistry?: { list: () => CollectionEntry[]; remove: (collectionName: string) => boolean };
  /**
   * Attempts for the pre-indexing embedding health probe. The probe can be
   * starved of an event-loop tick by a busy synchronous burst and time out
   * even though the provider is reachable; each retry's pause yields the loop
   * so a starved probe succeeds. A genuinely-down provider fails all attempts
   * and aborts with the typed `OllamaUnavailableError`. Defaults to 3.
   */
  healthCheckRetryAttempts?: number;
  /** Pause between health-probe attempts (ms). The pause yields the event loop. Defaults to 250. */
  healthCheckRetryDelayMs?: number;
  /**
   * Registry surface for the per-language code-version stamp
   * (bd tea-rags-mcp-frwka). Separate from the pipeline's own `record()`
   * because the stamp is a claim about WHICH layer this run rebuilt, and only
   * this layer knows the run mode. Omitted → nothing is stamped.
   */
  languageVersionStamper?: LanguageVersionStamper;
  /**
   * Registry surface for the codegraph-enabled fact of the finished run
   * (bd tea-rags-mcp-5m8g3). A recompute that rebuilt the codegraph layer
   * proves the flag belongs on — it never reaches the pipeline's `record()`,
   * the only other run-time writer of the dedicated field — so without this
   * stamp a legacy entry that predates the field composes without the
   * codegraph tools at call time. Omitted → nothing is stamped.
   */
  codegraphEnabledStamper?: CodegraphEnabledStamper;
  /**
   * Residual resolution: the pass an index run ends with (`--resolve-residual`,
   * or the cache-only re-apply of stored verdicts) and the CLI-driven pass on
   * the current generation. Omitted when codegraph is off.
   */
  residualResolution?: ResidualResolvePort;
  /**
   * Rewrites the `codegraph.*` payload a residual pass moved: the pass runs
   * after the run's own heal, so its edges reach Qdrant only through this one.
   * Omitted when codegraph or a deferring provider is off.
   */
  codegraphHeal?: CodegraphPayloadHealRunner;
  /**
   * Where the settled embedding throughput optimum of an endpoint + model is
   * read back for `infraHealth.embedding.throughputTune` (bd tea-rags-mcp-7ju66).
   * Omitted → the field is never reported.
   */
  embeddingThroughputOptima?: Pick<CollectionRegistryPort, "readEmbeddingThroughputOptimum">;
  /**
   * Where the last run's producer-starvation verdict is read back for
   * `infraHealth.embedding.producerStarvation` (bd tea-rags-mcp-y1ynz).
   * Omitted → the field is never reported.
   */
  embeddingProducerStarvation?: Pick<CollectionRegistryPort, "readEmbeddingProducerStarvation">;
  /**
   * The provider a collection's registry stamp resolves to — the one its
   * searches embed with (bd tea-rags-mcp-b91f5) — or undefined when no stamp
   * names one. `infraHealth.embedding` describes it (bd tea-rags-mcp-ay678).
   * Omitted, undefined or failing → this slice's own `embeddings`.
   */
  embeddingsForCollection?: (collectionName: string) => Promise<EmbeddingProvider | undefined>;
  /**
   * Why a collection's registry embedding stamp does not resolve, read AFTER
   * `embeddingsForCollection` ran for it (bd tea-rags-mcp-csprg). Feeds
   * `infraHealth.embeddingStamp`. Omitted → the field is never reported.
   */
  embeddingStampFailure?: EmbeddingStampHealthReader;
  /**
   * Managed llama-server pool state of the provider's model, for
   * `infraHealth.embedding.llamaServerPool` (bd tea-rags-mcp-lfs8e.8).
   * Omitted → the field is never reported.
   */
  llamaServerPoolHealth?: LlamaServerPoolHealthReader;
  /** Per-language code versions of this build, from the composition root. */
  languageCodeVersions?: ReadonlyMap<string, LanguageCodeVersions>;
  /**
   * Registry surface for the per-provider algorithm-version stamp
   * (bd tea-rags-mcp-xi2r9) — written here for the reason the language stamp
   * is: only this layer knows which providers a run rebuilt for every point.
   * Omitted → nothing is stamped.
   */
  trajectoryVersionStamper?: TrajectoryVersionStamper;
  /** `EnrichmentProvider.algorithmVersion` per provider key of this build. */
  trajectoryAlgorithmVersions?: ReadonlyMap<string, number>;
  /**
   * Declared scope of each chunk-set bump (bd tea-rags-mcp-j4oww): what a
   * scoped force must have re-chunked before it may advance a chunk-set stamp.
   * Omitted → every bump reads as unscoped.
   */
  languageChunkSetBumpScopes?: ReadonlyMap<string, ChunkSetBumpScopes>;
  /**
   * Drift report whose per-collection consumption this run clears
   * (bd tea-rags-mcp-p0phi). The reporter tells a reader once per server
   * session; the run that repairs the drift is what re-arms it, so a second
   * drift appearing later is still reported. Omitted → nothing is re-armed.
   */
  driftReporter?: IndexDriftConsumptionResetter;
  /**
   * How a path becomes its collection — the registry's entry when one claims
   * the path, the path hash otherwise (`createPathCollectionResolver`,
   * bd tea-rags-mcp-waj6k). EVERY derivation in this class goes through it,
   * Qdrant and DuckDB included: a project that moved keeps the collection its
   * entry recorded, and the pipeline resolves the same way, so splitting the
   * rule by addressee is what let a relocated project's run write one
   * collection while its status and stamps addressed another
   * (bd tea-rags-mcp-dxa9w). Defaults to the hash.
   */
  resolveCollectionForPath?: PathCollectionResolver;
  /**
   * The machine-wide claim on a collection (bd tea-rags-mcp-39xca.13): an
   * exclusive lock file taken before any indexing work and checked before the
   * Qdrant markers. `IngestFacade` always wires it over the snapshots dir; a
   * direct construction without it keeps only the in-process and Qdrant checks.
   */
  indexingLock?: CollectionIndexingLockPort;
  /**
   * Seeds a first index from a registered sibling working tree of the same
   * repository (bd tea-rags-mcp-k8gac). Omitted → every first index is an
   * ordinary one. `recordWorktreeProvenance` omitted → a seeded parent stays an
   * ordinary project instead of a worktree index (bd tea-rags-mcp-qc6y6).
   */
  worktreeSeed?: WorktreeSeedPort;
  /**
   * The env snapshot this slice's runs record into the registry — what the seed
   * gate compares a sibling's stamp against. Omitted → that axis is not compared.
   */
  envSnapshot?: Record<string, string>;
  /**
   * This process's build as loaded vs as on disk now (bd tea-rags-mcp-r4z09).
   * Every run compares them before any work and refuses on a mismatch.
   * Defaults to the codegraph daemon's build fingerprint — the same identity
   * the worker pools derive their daemon key from.
   */
  processBuildFingerprint?: ProcessBuildFingerprintSource;
  /**
   * Whether a rustc driver is on disk now (bd tea-rags-mcp-hjbow.9): status
   * reports a persisted `unavailable` it contradicts as `installed-pending`.
   * Omitted → the persisted status as recorded.
   */
  rustcDriverPresence?: RustcDriverPresenceProbe;
  /** The registered alias of an indexed path, which the recompute command names. Omitted → the path. */
  projectAliasForPath?: (absolutePath: string) => string | undefined;
  /** The project's docDrift.ignore scopes of a collection, for the status doc drift line. Omitted → none. */
  docDriftIgnoreLookup?: DocDriftIgnoreLookup;
}

/**
 * The build a process LOADED next to the build on disk NOW. `onDisk` is
 * undefined when the tree cannot be read — then there is nothing to compare,
 * and the run proceeds.
 */
export interface ProcessBuildFingerprintSource {
  loaded: () => string;
  onDisk: () => string | undefined;
}

const DEFAULT_PROCESS_BUILD_FINGERPRINT: ProcessBuildFingerprintSource = {
  loaded: getBuildFingerprint,
  onDisk: readOnDiskBuildFingerprint,
};

/** The one registry mutation this ops layer performs. */
export interface LanguageVersionStamper {
  stampLanguageVersions: (collectionName: string, stamp: Record<string, Partial<LanguageCodeVersions>>) => void;
  /**
   * The stamp as it stands — a scoped force advances a chunk-set axis only past
   * revisions it covered, so it must know where the axis is (bd tea-rags-mcp-j4oww).
   * Omitted → a scoped force stamps nothing.
   */
  get?: (collectionName: string) => { languageVersions?: Record<string, Partial<LanguageCodeVersions>> } | null;
}

/** The per-provider algorithm-version mutation this ops layer performs (bd tea-rags-mcp-xi2r9). */
export interface TrajectoryVersionStamper {
  stampTrajectoryVersions: (collectionName: string, stamp: Record<string, number>) => void;
}

/** The one drift-report mutation this ops layer performs. */
export interface IndexDriftConsumptionResetter {
  reset: (collectionName: string) => void;
}

/**
 * The one codegraph-fact registry mutation this ops layer performs
 * (bd tea-rags-mcp-5m8g3). Method-shaped so the concrete `CollectionRegistry`
 * satisfies it structurally, the way `LanguageVersionStamper` does.
 */
export interface CodegraphEnabledStamper {
  stampCodegraphEnabled: (collectionName: string) => void;
}

/**
 * The run's two coordinates, resolved ONCE by `IndexingOps#run` and threaded
 * through every branch: where the files are, and which collection the run
 * writes. A routed run (`IndexOptions.collectionRun`, bd tea-rags-mcp-fl2q.2)
 * names its collection — several share one path — so no branch may re-resolve
 * it from the path.
 */
/** Options a residual pass and its calibration share. */
export interface ResidualRunOptions {
  onProgress?: ProgressCallback;
  /**
   * The registry name of the collection to run on — a sub-collection resolved by
   * the caller (bd tea-rags-mcp-bp46g.10). Omitted → the collection the path resolves to.
   */
  collectionName?: string;
}

interface IndexRunTarget {
  path: string;
  collectionName: CollectionAlias;
  /** The route the pipelines scan with; absent on an unrouted run. */
  collectionRun?: IndexCollectionRun;
}

export class IndexingOps {
  private readonly qdrant: QdrantManager;
  private readonly embeddings: EmbeddingProvider;
  private readonly config: IngestCodeConfig;
  private readonly indexing: IndexPipeline;
  private readonly reindex: ReindexPipeline;
  private readonly enrichment: EnrichmentCoordinator;
  private readonly snapshotDir: string;
  private readonly statsCache?: StatsCache;
  /** Set only for a collection of type `recipes`. */
  private readonly recipeStatsBuilder?: RecipeStatsBuilder;
  private readonly allPayloadSignals?: PayloadSignalDescriptor[];
  private readonly statsAccumulators: readonly StatsAccumulatorDescriptor[];
  private readonly reranker?: RerankerPort;
  private readonly gitTimePeriods?: { fileMonths: number; chunkMonths: number };
  private readonly modelGuard?: EmbeddingModelGuardPort;
  private readonly codegraphPool?: GraphDbClientPool;
  private readonly childFootprintPurger?: Pick<CollectionFootprintPurger, "purge">;
  private readonly childCollectionRegistry?: IndexingOpsDeps["childCollectionRegistry"];
  /** The last residual pass per collection, reported on its status. */
  private readonly residualReports = new Map<string, ResidualPassReport>();
  private readonly healthCheckRetryAttempts: number;
  private readonly healthCheckRetryDelayMs: number;
  private readonly status: StatusModule;
  private readonly languageVersionStamper?: LanguageVersionStamper;
  private readonly codegraphEnabledStamper?: CodegraphEnabledStamper;
  private readonly residualResolution?: ResidualResolvePort;
  private readonly codegraphHeal?: CodegraphPayloadHealRunner;
  private readonly embeddingThroughputOptima?: Pick<CollectionRegistryPort, "readEmbeddingThroughputOptimum">;
  private readonly embeddingProducerStarvation?: Pick<CollectionRegistryPort, "readEmbeddingProducerStarvation">;
  private readonly llamaServerPoolHealth?: LlamaServerPoolHealthReader;
  private readonly embeddingsForCollection?: (collectionName: string) => Promise<EmbeddingProvider | undefined>;
  private readonly embeddingStampFailure?: EmbeddingStampHealthReader;
  private readonly languageCodeVersions?: ReadonlyMap<string, LanguageCodeVersions>;
  private readonly trajectoryVersionStamper?: TrajectoryVersionStamper;
  private readonly trajectoryAlgorithmVersions: ReadonlyMap<string, number>;
  private readonly languageChunkSetBumpScopes: ReadonlyMap<string, ChunkSetBumpScopes>;
  private readonly driftReporter?: IndexDriftConsumptionResetter;
  private readonly resolveCollectionForPath: PathCollectionResolver;
  /**
   * Collections an index operation of THIS process holds — from `run` entry
   * until the background enrichment it detached has settled
   * (bd tea-rags-mcp-62pgi). Keyed by the resolved collection name.
   */
  private readonly indexingCollections = new Set<string>();
  /**
   * When this process's last index operation on a collection let go of it
   * (epoch ms). Markers stamped at or before it came from that operation, so
   * they prove nothing about another session — without this, a retry after a
   * failed run would be refused for as long as the dead run's heartbeat is fresh.
   */
  private readonly indexingSettledAt = new Map<string, number>();
  /** Collection holds still waiting on the enrichment their operation detached. */
  private readonly pendingCollectionReleases = new Set<Promise<void>>();
  private readonly indexingLock?: CollectionIndexingLockPort;
  /** Lock files this process's operations hold, keyed like `indexingCollections`. */
  private readonly heldIndexingLocks = new Map<string, HeldCollectionIndexingLockPort>();
  private readonly worktreeSeed?: WorktreeSeedPort;
  private readonly envSnapshot?: Record<string, string>;
  private readonly processBuildFingerprint: ProcessBuildFingerprintSource;
  /**
   * Enrichment an operation started AFTER its pipeline run, keyed like
   * `indexingCollections` — today only the git rebuild of a seeded collection.
   * The collection stays claimed until it settles, exactly like the run's own
   * background enrichment. Never rejects.
   */
  private readonly trailingEnrichment = new Map<string, Promise<void>>();

  constructor(deps: IndexingOpsDeps) {
    this.qdrant = deps.qdrant;
    this.embeddings = deps.embeddings;
    this.config = deps.config;
    this.indexing = deps.indexing;
    this.reindex = deps.reindex;
    this.enrichment = deps.enrichment;
    this.snapshotDir = deps.snapshotDir;
    this.statsCache = deps.statsCache;
    if (deps.config.collectionContentType === "recipes") this.recipeStatsBuilder = new RecipeStatsBuilder(deps);
    this.allPayloadSignals = deps.allPayloadSignals;
    this.statsAccumulators = deps.statsAccumulators ?? [];
    this.reranker = deps.reranker;
    this.gitTimePeriods = deps.gitTimePeriods;
    this.modelGuard = deps.modelGuard;
    this.codegraphPool = deps.codegraphPool;
    this.childFootprintPurger = deps.childFootprintPurger;
    this.childCollectionRegistry = deps.childCollectionRegistry;
    this.healthCheckRetryAttempts = deps.healthCheckRetryAttempts ?? DEFAULT_HEALTH_CHECK_RETRY_ATTEMPTS;
    this.healthCheckRetryDelayMs = deps.healthCheckRetryDelayMs ?? DEFAULT_HEALTH_CHECK_RETRY_DELAY_MS;
    // The coordinator's provider list IS the running composition's — bootstrap
    // has already applied `enableGitMetadata`. It frames the enrichment health
    // report, which must not shrink to whatever the last run happened to touch
    // (bd tea-rags-mcp-x2u65).
    this.resolveCollectionForPath = deps.resolveCollectionForPath ?? hashCollectionForPath;
    this.status = new StatusModule(
      deps.qdrant,
      deps.snapshotDir,
      deps.codegraphPool,
      deps.enrichment.providerKeys,
      // Status answers about the SAME collection the run writes, which for a
      // relocated project is its registry entry's, not its path's hash.
      this.resolveCollectionForPath,
      // The lock the runs claim is the one status asks whether their writer
      // still lives (bd tea-rags-mcp-f93ao).
      deps.indexingLock,
      // The thresholds a residual pass applies model edges at (2m83f.38).
      deps.residualResolution?.thresholds,
      deps.rustcDriverPresence,
      deps.projectAliasForPath,
      // The prime doc drift line counts live docs only (bd tea-rags-mcp-ltqx3)
      // and no doc the project's docDrift.ignore declares.
      DOC_ARCHIVE_GLOBS,
      deps.docDriftIgnoreLookup,
      async (graphDb) => countUndocumentedEnvVariables(await readUndocumentedEnvVariables(graphDb)),
    );
    this.languageVersionStamper = deps.languageVersionStamper;
    this.codegraphEnabledStamper = deps.codegraphEnabledStamper;
    this.residualResolution = deps.residualResolution;
    this.codegraphHeal = deps.codegraphHeal;
    this.embeddingThroughputOptima = deps.embeddingThroughputOptima;
    this.embeddingProducerStarvation = deps.embeddingProducerStarvation;
    this.llamaServerPoolHealth = deps.llamaServerPoolHealth;
    this.embeddingsForCollection = deps.embeddingsForCollection;
    this.embeddingStampFailure = deps.embeddingStampFailure;
    this.languageCodeVersions = deps.languageCodeVersions;
    this.trajectoryVersionStamper = deps.trajectoryVersionStamper;
    this.trajectoryAlgorithmVersions = deps.trajectoryAlgorithmVersions ?? new Map();
    this.languageChunkSetBumpScopes = deps.languageChunkSetBumpScopes ?? new Map();
    this.driftReporter = deps.driftReporter;
    this.indexingLock = deps.indexingLock;
    this.worktreeSeed = deps.worktreeSeed;
    this.envSnapshot = deps.envSnapshot;
    this.processBuildFingerprint = deps.processBuildFingerprint ?? DEFAULT_PROCESS_BUILD_FINGERPRINT;
  }

  /**
   * Index a codebase — first index, force re-index, or incremental fallback.
   *
   * `enrichmentProgress` (CLI only) is registered on the shared coordinator
   * before any pipeline runs, so both the full and incremental paths emit
   * per-(provider, level) progress through it. The call itself returns once
   * embeddings + alias are done (enrichment continues in the background) —
   * callers that must outlive enrichment await {@link whenEnrichmentComplete}.
   *
   * Refuses with `IndexingAlreadyInProgressError` when the collection is already
   * being indexed, here or in another session (bd tea-rags-mcp-62pgi). This is
   * the one entry both MCP `index_codebase` and the CLI worker reach, and the
   * check runs once per call — the `--force-enrichments` sync leg and recompute
   * run inside it and never meet the check again.
   */
  async run(
    path: string,
    options?: IndexOptions,
    progressCallback?: ProgressCallback,
    enrichmentProgress?: EnrichmentProgressCallback,
  ): Promise<IndexStats> {
    // First of all: a stale process would run its worker pools on another build
    // than itself (bd tea-rags-mcp-r4z09). Nothing is claimed, deleted or written.
    this.assertProcessBuildCurrent();
    // Claimed before anything shared is touched: a refused call must not reset
    // the profiler or swap the progress sink out from under the running one.
    const target = await this.resolveRunTarget(path, options);
    const collectionName = await this.claimCollectionForIndexing(target, options);
    let heldUntilEnrichmentSettles = false;
    const startedAtMs = Date.now();
    try {
      const ranStats = await this.runClaimed(target, options, progressCallback, enrichmentProgress);
      const rejectedRecipeFiles = await new SkippedFileStore(this.snapshotDir, collectionName).rejectedRecipeFiles();
      const stats = await this.withRustcDriverStatus(
        rejectedRecipeFiles ? { ...ranStats, rejectedRecipeFiles } : ranStats,
        collectionName,
        startedAtMs,
      );
      heldUntilEnrichmentSettles = true;
      const release = this.releaseCollectionWhenEnrichmentSettles(
        collectionName,
        this.residualPassAfterSettle(collectionName, path, options, progressCallback),
      );
      this.pendingCollectionReleases.add(release);
      void release.finally(() => this.pendingCollectionReleases.delete(release));
      return stats;
    } finally {
      if (!heldUntilEnrichmentSettles) await this.releaseCollectionForIndexing(collectionName);
    }
  }

  /**
   * Attach the rustc driver status this run's codegraph pass persisted (bd
   * s3i8m). The pass runs in the enrichment worker and records the status in the
   * codegraph DB; a record older than the run's start is an earlier run's, and a
   * run whose enrichment detached has not resolved Rust yet — both attach
   * nothing. A failed read never touches the run's outcome.
   */
  private async withRustcDriverStatus(
    stats: IndexStats,
    collectionName: string,
    startedAtMs: number,
  ): Promise<IndexStats> {
    let record: RustcDriverStatusRecord | undefined;
    try {
      record = await this.status.readRustcDriverStatus(collectionName);
    } catch {
      return stats;
    }
    if (record === undefined || record.recordedAtMs < startedAtMs) return stats;
    return { ...stats, rustcDriver: record.status };
  }

  /** A residual pass's target: the named collection (`--collection`), else the path's own. */
  private async residualRunTarget(path: string, collectionName: string | undefined): Promise<IndexRunTarget> {
    if (collectionName === undefined) return this.resolveRunTarget(path, undefined);
    return { path, collectionName: collectionAliasOfRegistryEntry({ collectionName }) };
  }

  /**
   * Resolve the run's target once: the collection `collectionRun` names, else
   * the one the path resolves to — the same name every branch used to
   * re-resolve on its own.
   */
  private async resolveRunTarget(path: string, options: IndexOptions | undefined): Promise<IndexRunTarget> {
    const absolutePath = await validatePath(path);
    const collectionRun = options?.collectionRun;
    if (collectionRun) return { path, collectionName: collectionRun.targetCollection, collectionRun };
    return { path, collectionName: await this.resolveCollectionForPath(absolutePath) };
  }

  private async runClaimed(
    target: IndexRunTarget,
    options: IndexOptions | undefined,
    progressCallback: ProgressCallback | undefined,
    enrichmentProgress: EnrichmentProgressCallback | undefined,
  ): Promise<IndexStats> {
    // Reset the stage profiler at the true start of an indexing session (csyve)
    // — before the embedding health probe records "embed-warmup" and before the
    // reindex path's "qdrant-setup" migration sweep. Previously reset lived in
    // BaseIndexingPipeline.scanFiles, which ran AFTER those pre-scan stages and
    // wiped their measurements.
    pipelineLog.resetProfiler();
    this.enrichment.setEnrichmentProgress(enrichmentProgress);
    await this.assertSelectedLanguagesPresent(target, options);
    if (isEnrichmentRecompute(options)) {
      return this.recomputeEnrichments(target, options.forceEnrichments, options.languages, progressCallback);
    }
    const rechunk = rechunkSelectorOf(options);
    if (rechunk) return this.scopedRechunk(target, rechunk, progressCallback);
    const stats = await this.indexTree(target, options, progressCallback);
    await this.recordWorktreeProvenance(target, stats);
    return stats;
  }

  /** An incremental, a (seeded) first index, or a forced reindex — whichever the tree's state calls for. */
  private async indexTree(
    target: IndexRunTarget,
    options: IndexOptions | undefined,
    progressCallback: ProgressCallback | undefined,
  ): Promise<IndexStats> {
    let worktreeSeed: WorktreeSeedReport | undefined;
    if (!options?.forceReindex) {
      const incremental = await this.tryIncrementalIndex(target, progressCallback);
      if (incremental) {
        await this.resumePendingWorktreeSeed(target);
        return incremental;
      }
      // No collection yet: a first index, which a sibling working tree may seed.
      const seeded = await this.trySeedFromWorktree(target, options, progressCallback);
      if (seeded?.stats) return seeded.stats;
      worktreeSeed = seeded?.report;
    }
    // Force-reindex: drop the codegraph DB named after the LOGICAL collection
    // before the pipeline rebuilds. A versioned build writes `<name>_v<N>.duckdb`,
    // so `<name>.duckdb` is either a pre-alias legacy database or a shadow an
    // alias-addressed write left behind — and the rebuild must not inherit
    // either. Generations are left to the version sweep and `finalizeReindex`.
    // Found through the directory listing: the logical name is not a physical
    // one, so only a file that is actually there is removed (bd tea-rags-mcp-39xca.1).
    // Non-fatal when codegraph is disabled.
    if (options?.forceReindex && this.codegraphPool) {
      const aliasCollectionName = target.collectionName;
      // Compared as text on purpose: the one database this looks for is the file
      // that carries the LOGICAL name, which the brands otherwise keep apart.
      const physicalCollectionName = this.codegraphPool
        .listCollectionDbNames(aliasCollectionName)
        .find((name: string) => name === aliasCollectionName);
      if (physicalCollectionName) await this.codegraphPool.removeCollection(physicalCollectionName);
    }
    const stats = await this.fullIndex(target, options, progressCallback);
    return worktreeSeed ? { ...stats, worktreeSeed } : stats;
  }

  /**
   * Every completed run of a PARENT collection whose tree is a linked worktree
   * leaves it a worktree index (bd tea-rags-mcp-qc6y6, npjz5), however the run
   * started — seeded or ordinary first index, forced reindex, incremental — so
   * an entry that leaked unstamped is backfilled by its next run. Called after
   * the run recorded the entry; `WorktreeSeedOps#recordWorktreeProvenance` owns
   * the guards (linked worktree, entry unstamped, name free) and, unless a seed
   * names its source, which sibling the worktree is OF. A child stays unnamed
   * under its parent.
   */
  private async recordWorktreeProvenance(target: IndexRunTarget, stats: IndexStats): Promise<void> {
    if (!this.worktreeSeed?.recordWorktreeProvenance) return;
    if (target.collectionRun?.registryExtras?.childName !== undefined) return;
    const seed = stats.worktreeSeed;
    this.worktreeSeed.recordWorktreeProvenance({
      targetPath: await validatePath(target.path),
      targetCollection: target.collectionName,
      ...(seed?.status === "seeded" ? { source: seed.source } : {}),
    });
  }

  /**
   * Refuse a run from a process whose loaded build is no longer the build on
   * disk (bd tea-rags-mcp-r4z09). The worker pools a run spawns load their
   * modules from disk, so after a rebuild under a live server the run would
   * span two builds — on taxdome every codegraph prefetch failed against a
   * daemon keyed by the other build, and the run still completed. An unreadable
   * tree (`onDisk` undefined) has nothing to compare and proceeds.
   */
  private assertProcessBuildCurrent(): void {
    const onDisk = this.processBuildFingerprint.onDisk();
    if (onDisk === undefined) return;
    const loaded = this.processBuildFingerprint.loaded();
    if (onDisk !== loaded) throw new IndexingProcessBuildStaleError({ loaded, onDisk });
  }

  /**
   * Take the collection for one index operation, or refuse (bd tea-rags-mcp-62pgi,
   * tea-rags-mcp-39xca.13). Three checks, most local first:
   *
   * 1. This process — the in-process set. Check and claim are adjacent with no
   *    await between them, so two calls racing here cannot both pass.
   * 2. This machine — the exclusive indexing lock file, created before any
   *    indexing work. It closes the window in which an incremental run has
   *    published nothing to Qdrant yet (no marker until it closes, no `_run`
   *    until enrichment begins), and it separates two facades of one server.
   *    Keyed by the resolved LOGICAL name, like the set, never the alias target:
   *    a first index creates the alias and a force reindex moves it to a new
   *    `_vN` while the operation still runs, so a target-keyed lock would change
   *    identity under a live claim.
   * 3. Anywhere — the persisted Qdrant markers, for a Qdrant shared across
   *    machines. Read BEFORE this operation writes a marker of its own, so the
   *    operation can never mistake itself for another session.
   *
   * A refusal at 2 or 3 gives back everything already taken.
   */
  private async claimCollectionForIndexing(target: IndexRunTarget, options: IndexOptions | undefined): Promise<string> {
    const aliasCollectionName = target.collectionName;
    if (!(await this.tryClaimCollection(aliasCollectionName, describeIndexOperation(options)))) {
      throw new IndexingAlreadyInProgressError(target.path);
    }
    return aliasCollectionName;
  }

  /**
   * The three checks of {@link claimCollectionForIndexing}, answering instead of
   * throwing, so a claim on a collection the caller does not index — a seed
   * source — takes the very same locks. `false` gives back everything taken.
   */
  private async tryClaimCollection(collectionName: string, operation: string): Promise<boolean> {
    if (this.indexingCollections.has(collectionName)) return false;
    this.indexingCollections.add(collectionName);

    try {
      let supersededDeadWriterAt: number | undefined;
      if (this.indexingLock) {
        const held = await this.indexingLock.tryAcquire(collectionName, operation);
        if (!held) return await this.abandonClaim(collectionName);
        this.heldIndexingLocks.set(collectionName, held);
        if (held.tookOverStaleLock) supersededDeadWriterAt = Date.now();
      }
      // A takeover proves the previous writer dead, so the marker evidence it
      // left — a heartbeat the timer still calls fresh after a kill -9 — is
      // discounted like this process's own settled runs (bd tea-rags-mcp-nhd1s).
      const inFlightElsewhere = await isCollectionIndexingInFlight(this.qdrant, collectionName, {
        ownRunsSettledAt: supersededDeadWriterAt ?? this.indexingSettledAt.get(collectionName),
      });
      if (inFlightElsewhere) return await this.abandonClaim(collectionName);
      if (supersededDeadWriterAt !== undefined) {
        await this.reclaimDeadWriterBuilds(collectionName, supersededDeadWriterAt);
      }
      return true;
    } catch (error) {
      await this.abandonClaim(collectionName);
      throw error;
    }
  }

  /**
   * After a takeover, drop the versioned builds the dead writer left unpromoted
   * (bd tea-rags-mcp-nhd1s). Its `_vN` keeps a heartbeat the timer calls fresh
   * for the whole stale window, so the lazy sweep at the next run's start skips
   * it on that lease and status reads "being indexed, 0 chunks" meanwhile. The
   * takeover proved that writer dead, so its evidence up to the takeover is
   * discounted and the ordinary sweep reclaims it — the served version and a
   * first-ever build (no alias yet) are never touched by that sweep. Best
   * effort: a failure leaves the build for the next sweep, never fails the claim.
   */
  private async reclaimDeadWriterBuilds(collectionName: string, deadWriterEvidenceUpTo: number): Promise<void> {
    try {
      const pool = this.codegraphPool;
      const reclaimed = await cleanupOrphanedVersions(
        this.qdrant,
        collectionName,
        pool
          ? async (physicalCollectionName) => {
              await pool.removeCollection(physicalCollectionName);
            }
          : undefined,
        { deadWriterEvidenceUpTo },
      );
      if (reclaimed > 0 && isDebug()) {
        console.error(`[IndexingOps] reclaimed ${reclaimed} build(s) a dead writer left on ${collectionName}`);
      }
    } catch (error) {
      if (isDebug()) console.error(`[IndexingOps] could not reclaim dead-writer builds of ${collectionName}:`, error);
    }
  }

  /** Give back a claim no operation ran under; always `false`, for the caller to return. */
  private async abandonClaim(collectionName: string): Promise<false> {
    const lockReleased = this.releaseIndexingLock(collectionName);
    this.indexingCollections.delete(collectionName);
    await lockReleased;
    return false;
  }

  /**
   * Hold a seed SOURCE for the clone's duration (bd tea-rags-mcp-k8gac): the
   * same claim an index run takes, so a run on the sibling — here, in another
   * session, or on another machine sharing the Qdrant — can neither be under
   * way while its snapshot is taken nor start before the clone is done.
   *
   * Released without stamping `indexingSettledAt`: that instant discounts
   * marker evidence as this process's OWN finished run, and the seed wrote
   * none on the sibling.
   */
  private async claimSeedSource(collectionName: string): Promise<WorktreeSeedSourceRelease | undefined> {
    if (!(await this.tryClaimCollection(collectionName, "worktree-seed-source"))) return undefined;
    return async () => {
      await this.abandonClaim(collectionName);
    };
  }

  /**
   * Hold the collection until the enrichment the operation detached has settled,
   * then run `afterSettle` while still holding it. Waits on the collection the
   * run actually wrote — the alias target — because that is the name its
   * completion is tracked under. Never rejects.
   */
  private async releaseCollectionWhenEnrichmentSettles(
    collectionName: string,
    afterSettle?: (physicalCollectionName: PhysicalCollectionName) => Promise<void>,
  ): Promise<void> {
    try {
      let physicalCollectionName = resolvePhysicalCollection(collectionName, []);
      try {
        physicalCollectionName = resolvePhysicalCollection(collectionName, await this.qdrant.aliases.listAliases());
      } catch {
        // No alias listing: the run addressed the collection under this name.
      }
      await this.enrichment.whenCompletionsSettled(physicalCollectionName);
      // Awaited only when there is one: the release must land in the same tick
      // as before for every run that started nothing afterwards.
      const trailing = this.trailingEnrichment.get(collectionName);
      if (trailing) await trailing;
      // Same rule: a run with no pass afterwards must not gain a tick either.
      if (afterSettle) {
        await afterSettle(physicalCollectionName).catch((error: unknown) => {
          console.error(`[IndexingOps] residual pass on ${collectionName} failed:`, error);
        });
      }
    } finally {
      this.trailingEnrichment.delete(collectionName);
      await this.releaseCollectionForIndexing(collectionName);
    }
  }

  /**
   * The residual pass the run ends with, or none when codegraph is off for it.
   * `--resolve-residual` names the model to ask; without it the residual ops
   * decide whether stored verdicts need re-applying.
   */
  private residualPassAfterSettle(
    collectionName: string,
    path: string,
    options: IndexOptions | undefined,
    progressCallback: ProgressCallback | undefined,
  ): ((physicalCollectionName: PhysicalCollectionName) => Promise<void>) | undefined {
    const residual = this.residualResolution;
    if (!residual?.resolveAfterIndex || !this.codegraphPool) return undefined;
    return async (physicalCollectionName) => {
      const report = await residual.resolveAfterIndex?.({
        logicalName: collectionName,
        physicalCollectionName,
        projectRoot: await validatePath(path),
        ...(options?.resolveResidual !== undefined ? { model: options.resolveResidual } : {}),
        ...(progressCallback ? { onProgress: progressCallback } : {}),
      });
      if (report) {
        this.residualReports.set(collectionName, await this.healAfterResidual(report, physicalCollectionName));
      }
    };
  }

  /**
   * Run the payload heal when the pass changed the model edges, so rerank sees
   * the new fanIn / PageRank. A failed heal is logged and leaves the report as
   * the pass made it; the next run's heal diffs against the same baseline.
   */
  private async healAfterResidual(
    report: ResidualPassReport,
    physicalCollectionName: PhysicalCollectionName,
  ): Promise<ResidualPassReport> {
    if (!this.codegraphHeal || report.derived === "unchanged") return report;
    try {
      const { pointsRewritten, filesTouched } = await this.codegraphHeal.run(physicalCollectionName, new Set());
      return { ...report, payloadHeal: { pointsRewritten, filesTouched } };
    } catch (error) {
      console.error(`[IndexingOps] payload heal after the residual pass failed:`, error);
      return report;
    }
  }

  /**
   * Let go of the collection in the same tick the operation ended — the instant
   * `indexingSettledAt` must record — and only then wait for the lock file to be
   * unlinked. Releasing a lock drops this process's hold on it synchronously, so
   * an operation this process admits next takes the file over instead of meeting
   * its predecessor's lock.
   */
  private async releaseCollectionForIndexing(collectionName: string): Promise<void> {
    const lockReleased = this.releaseIndexingLock(collectionName);
    this.indexingCollections.delete(collectionName);
    this.indexingSettledAt.set(collectionName, Date.now());
    await lockReleased;
  }

  /**
   * A failed release is logged, not thrown: it must not replace the operation's
   * own result or error. The lock it leaves is no longer held by this process, so
   * this process's next claim takes it over; another process finds it stale once
   * this one exits, or once its stopped heartbeat ages out.
   */
  private async releaseIndexingLock(collectionName: string): Promise<void> {
    const held = this.heldIndexingLocks.get(collectionName);
    if (!held) return;
    this.heldIndexingLocks.delete(collectionName);
    try {
      await held.release();
    } catch (error) {
      console.error(`[IndexingOps] could not release the indexing lock of ${collectionName}:`, error);
    }
  }

  /**
   * The project's admitted files under this slice's admission — the scanner an
   * index run builds, with the run's `extensions` / `ignorePatterns` overrides
   * — and the digest of those inputs (bd tea-rags-mcp-fl2q.2.7).
   */
  async scanProject(
    path: string,
    options?: Pick<IndexOptions, "extensions" | "ignorePatterns">,
  ): Promise<{ files: string[]; admissionDigest: string }> {
    const absolutePath = await validatePath(path);
    return this.indexing.scanProject(absolutePath, {
      extensions: options?.extensions,
      customIgnorePatterns: options?.ignorePatterns,
    });
  }

  /** See `IndexPipeline#listFilesMissingFromStore`. */
  async listFilesMissingFromStore(
    path: string,
    query: Parameters<IndexPipeline["listFilesMissingFromStore"]>[1],
  ): ReturnType<IndexPipeline["listFilesMissingFromStore"]> {
    return this.indexing.listFilesMissingFromStore(await validatePath(path), query);
  }

  /** The admission digest `scanProject` reports, without walking the tree (bd tea-rags-mcp-fl2q.2.9). */
  async admissionDigest(path: string): Promise<string> {
    return this.indexing.admissionDigest(await validatePath(path));
  }

  /**
   * Refresh main's doc references over the project's docs sub-collection files
   * without indexing main (bd tea-rags-mcp-j4osh) — the pass a children-only
   * run owes, since only main's run reaches the parent's doc-reference hook.
   */
  async refreshSubCollectionDocReferences(
    path: string,
    collectionRun: IndexCollectionRun,
  ): Promise<SubCollectionDocReferenceRefreshOutcome> {
    return this.reindex.refreshSubCollectionDocReferences(path, collectionRun);
  }

  /**
   * Resolve once the current run's background enrichment has settled. Lets a
   * short-lived caller (the CLI worker) keep its process alive until every
   * provider finishes, even though `run` returned at embedding completion.
   * Never rejects — failure is read from the terminal markers via getStatus.
   */
  async whenEnrichmentComplete(): Promise<void> {
    await this.enrichment.whenComplete();
    // ...and until the operation that detached it has let go of its collection,
    // so a caller that waits here and then indexes again is never refused by its
    // own finished run (bd tea-rags-mcp-62pgi).
    await Promise.all([...this.pendingCollectionReleases]);
  }

  /**
   * Residual resolution against the collection's current generation, without
   * indexing (`tea-rags resolve-codegraph-residual`). Holds the collection like
   * an index run, so the two never overlap.
   */
  async resolveResidual(
    path: string,
    model: string,
    options: ResidualRunOptions & { mode?: ResidualPassMode } = {},
  ): Promise<ResidualPassReport> {
    const mode = options.mode ?? "ask";
    if (!this.residualResolution) {
      return skippedResidualReport("codegraph is disabled (CODEGRAPH_ENABLED=false)", mode);
    }
    this.assertProcessBuildCurrent();
    const projectRoot = await validatePath(path);
    const collectionName = await this.claimCollectionForIndexing(
      await this.residualRunTarget(path, options.collectionName),
      undefined,
    );
    try {
      const physicalCollectionName = await this.physicalCollectionOf(collectionName);
      const report = await this.residualResolution.resolve({
        logicalName: collectionName,
        physicalCollectionName,
        projectRoot,
        model,
        mode,
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      });
      return await this.healAfterResidual(report, physicalCollectionName);
    } finally {
      await this.releaseCollectionForIndexing(collectionName);
    }
  }

  /**
   * Calibration of `model` over the collection's static site sample
   * (`resolve-codegraph-residual --calibrate`). Holds the collection like a
   * pass; writes verdicts only, never edges.
   */
  async calibrateResidual(
    path: string,
    model: string,
    options: ResidualRunOptions = {},
  ): Promise<ResidualCalibrationReport> {
    if (!this.residualResolution?.calibrate) {
      return skippedCalibrationReport("codegraph is disabled (CODEGRAPH_ENABLED=false)");
    }
    this.assertProcessBuildCurrent();
    const projectRoot = await validatePath(path);
    const collectionName = await this.claimCollectionForIndexing(
      await this.residualRunTarget(path, options.collectionName),
      undefined,
    );
    try {
      return await this.residualResolution.calibrate({
        logicalName: collectionName,
        physicalCollectionName: await this.physicalCollectionOf(collectionName),
        projectRoot,
        model,
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      });
    } finally {
      await this.releaseCollectionForIndexing(collectionName);
    }
  }

  /** The collection the alias currently points at; the name itself when aliases cannot be listed. */
  private async physicalCollectionOf(collectionName: string): Promise<PhysicalCollectionName> {
    try {
      return resolvePhysicalCollection(collectionName, await this.qdrant.aliases.listAliases());
    } catch {
      return resolvePhysicalCollection(collectionName, []);
    }
  }

  /**
   * Deprecated explicit reindex path. Kept for IngestFacade.reindexChanges
   * which forwards here.
   */
  async reindexChanges(path: string, progressCallback?: ProgressCallback): Promise<ChangeStats> {
    this.assertProcessBuildCurrent();
    // Session start for the deprecated explicit-reindex entry — reset the
    // profiler here too so "embed-warmup" survives to the stage summary (csyve).
    pipelineLog.resetProfiler();
    await this.checkEmbeddingHealth();
    const aliasCollectionName = await this.resolveCollectionForPath(await validatePath(path));
    const result = await this.reindex.reindexChanges(
      path,
      progressCallback,
      await this.syncChunkingOverrides(aliasCollectionName),
    );
    await this.refreshStats(path);
    return result;
  }

  /**
   * Indexing status with infrastructure health checks.
   *
   * Does NOT swallow typed Qdrant errors — QdrantStartingError /
   * QdrantRecoveringError / QdrantUnavailableError propagate to the MCP
   * middleware, which formats them with the appropriate retry hint. Callers
   * that just want a boolean can still use `qdrant.checkHealth()` directly.
   */
  async getStatus(path: string, options?: { collectionName?: string }): Promise<IndexStatus> {
    // A named sub-collection reports its own index, not the path's (bd tea-rags-mcp-k40h7).
    const aliasCollectionName = options?.collectionName ?? (await this.resolveCollectionForPath(path));

    // Real Qdrant call — serves as the health probe.
    // Throws a typed error (QdrantStartingError / QdrantRecoveringError /
    // QdrantUnavailableError) on connection failure, which propagates to
    // the MCP middleware. Works for both embedded and external Qdrant:
    //   - embedded daemon alive but HTTP not bound → Starting/Recovering
    //   - external Qdrant down → Unavailable (no daemon probe available)
    // Only if this call succeeds do we mark qdrant.available = true below.
    const exists = await this.qdrant.collectionExists(aliasCollectionName);

    // Every read below is independent of the others, and a probe of an
    // unreachable endpoint waits out its timeout — issued one after another the
    // probes stacked those waits on every prime (bd o4p5l). They all start now;
    // failures still surface in the order the reads were once awaited.
    const collectionRequest = exists
      ? Promise.all([
          this.qdrant.getCollectionInfo(aliasCollectionName),
          this.qdrant.getCollectionDiskBytes(aliasCollectionName),
        ])
      : undefined;
    const statusRequest = this.status.getIndexStatus(path, options?.collectionName);
    // Started but not awaited yet: its rejection is observed in the settle below.
    collectionRequest?.catch(() => undefined);
    statusRequest.catch(() => undefined);
    // The provider this collection is embedded with — the one search and
    // indexing resolve for it — not this slice's process default (ay678).
    const embeddings = await this.statusEmbeddingsFor(aliasCollectionName);
    const activeProbe = embeddings.checkHealth().then((healthy) => ({
      healthy,
      // The endpoint this process is actually using right now — under failover
      // it differs from the configured primary, and that difference is the
      // first thing a "why was this run slow" diagnosis needs to see. Read once
      // the active probe settled, as it is the probe that can flip failover.
      activeUrl: embeddings.getBaseUrl?.(),
    }));
    // Track BOTH primary and fallback embedding endpoints. Symmetric with
    // qdrant.url tracking: the prime CLI digest reads these to show the
    // operator which endpoint the project was last indexed against AND its
    // configured backup. Prefer getPrimaryBaseUrl (ignores runtime
    // failover state) over getBaseUrl (currently-active URL) — for display
    // / persistence we want CONFIGURED primary. Omit fallbackUrl when the
    // provider does not expose a fallback (ONNX, Voyage, Ollama without
    // EMBEDDING_FALLBACK_URL).
    const configuredPrimaryUrl = embeddings.getPrimaryBaseUrl?.();
    const fallbackUrl = embeddings.getFallbackBaseUrl?.();
    // Live-probe the fallback endpoint separately — checkHealth above only
    // probes the ACTIVE endpoint, so the digest would otherwise show the
    // fallback URL with no indication of whether the backup is actually up.
    const fallbackProbe = fallbackUrl !== undefined ? embeddings.checkFallbackHealth?.() : undefined;
    // Probe the CONFIGURED primary independently: `checkHealth` above reports
    // the ACTIVE endpoint (the fallback once failover flips), so the digest
    // would otherwise lose the primary's true status under failover. Only when
    // a primary url is known and the provider exposes the probe.
    const primaryProbe =
      (configuredPrimaryUrl ?? embeddings.getBaseUrl?.()) !== undefined ? embeddings.checkPrimaryHealth?.() : undefined;
    // Best-effort probe of the RUNNING daemon's reported version. getServerVersion
    // swallows all errors → undefined, so this never blocks or fails get_index_status.
    const versionRequest = this.qdrant.getServerVersion();
    const [{ healthy: embeddingHealthy, activeUrl }, fallbackAvailable, primaryAvailable, qdrantVersion] =
      await Promise.all([activeProbe, fallbackProbe, primaryProbe, versionRequest]);
    // Track BOTH primary and fallback embedding endpoints (see above). With no
    // configured primary (a managed pool), the endpoint is read AFTER the probes:
    // a managed provider's probe is what peers it onto the serving pool (ay678).
    const primaryUrl = configuredPrimaryUrl ?? embeddings.getBaseUrl?.();
    // The reason is read AFTER the probes above - it is what they just recorded.
    const primaryUnavailableReason =
      primaryAvailable === false ? embeddings.getPrimaryUnavailableReason?.() : undefined;
    const fallbackUnavailableReason =
      fallbackAvailable === false ? embeddings.getFallbackUnavailableReason?.() : undefined;
    // What the throughput tuner last settled on for the embedding identity in
    // use right now — the run that just finished recorded it before this read.
    // Keyed exactly as the tuner keys it: provider + endpoint SET + model (y1ynz).
    const tuneEndpointUrl = embeddings.getThroughputTuneEndpointUrl?.() ?? activeUrl;
    const throughputTune =
      tuneEndpointUrl !== undefined
        ? this.embeddingThroughputOptima?.readEmbeddingThroughputOptimum?.(
            tuneEndpointUrl,
            embeddings.getModel(),
            embeddings.getProviderName(),
          )
        : undefined;
    // Whether this project's last run starved its embed stage — read from the
    // entry that run recorded (bd tea-rags-mcp-y1ynz).
    const producerStarvation = this.embeddingProducerStarvation?.readEmbeddingProducerStarvation?.(aliasCollectionName);
    // A managed pool still provisioning, retrying or failed (bd tea-rags-mcp-lfs8e.8).
    const llamaServerPool = this.llamaServerPoolHealth?.readLlamaServerPoolHealth(embeddings.getModel());
    // Read after `statusEmbeddingsFor` above: the failure is recorded by that resolution.
    const stampFailure = this.embeddingStampFailure?.(aliasCollectionName);
    const infraHealth: IndexStatus["infraHealth"] = {
      qdrant: {
        available: true,
        url: this.qdrant.url,
        ...(qdrantVersion !== undefined ? { version: qdrantVersion } : {}),
      },
      embedding: {
        available: embeddingHealthy,
        provider: embeddings.getProviderName(),
        ...(primaryUrl !== undefined ? { url: primaryUrl } : {}),
        ...(activeUrl !== undefined ? { activeUrl } : {}),
        ...(primaryAvailable !== undefined ? { primaryAvailable } : {}),
        ...(primaryUnavailableReason !== undefined ? { primaryUnavailableReason } : {}),
        ...(fallbackUrl !== undefined ? { fallbackUrl } : {}),
        ...(fallbackAvailable !== undefined ? { fallbackAvailable } : {}),
        ...(fallbackUnavailableReason !== undefined ? { fallbackUnavailableReason } : {}),
        ...(throughputTune !== undefined ? { throughputTune } : {}),
        ...(producerStarvation !== undefined ? { producerStarvation } : {}),
        ...(llamaServerPool !== undefined ? { llamaServerPool } : {}),
      },
      ...(stampFailure !== undefined
        ? {
            embeddingStamp: {
              status: "invalid" as const,
              message: stampFailure.message,
              ...(stampFailure.hint !== undefined ? { hint: stampFailure.hint } : {}),
            },
          }
        : {}),
    };

    // Collection size + quantization — embedded only, best-effort, grouped into
    // the Qdrant infra-health block. getCollectionDiskBytes returns undefined for
    // external Qdrant or on any fs error; quantization comes from the same
    // getCollectionInfo round-trip that yields status / optimizerStatus.
    if (collectionRequest) {
      const [info, indexSizeBytes] = await collectionRequest;
      infraHealth.qdrant.status = info.status;
      infraHealth.qdrant.optimizerStatus = info.optimizerStatus;
      infraHealth.qdrant.quantization = info.quantization;
      if (indexSizeBytes !== undefined) infraHealth.qdrant.indexSizeBytes = indexSizeBytes;
    }

    const status = await statusRequest;
    const residualResolution = this.residualReports.get(aliasCollectionName);
    return { ...status, infraHealth, ...(residualResolution ? { residualResolution } : {}) };
  }

  /**
   * The provider `infraHealth.embedding` describes: the collection's registry
   * resolution when one names a provider, else this slice's own. A resolution
   * that fails degrades to the slice's provider — a status read never throws
   * on it (bd tea-rags-mcp-ay678).
   */
  private async statusEmbeddingsFor(collectionName: string): Promise<EmbeddingProvider> {
    try {
      return (await this.embeddingsForCollection?.(collectionName)) ?? this.embeddings;
    } catch {
      return this.embeddings;
    }
  }

  /**
   * Drop all indexed data for a codebase and invalidate the model-guard cache.
   *
   * Holds the claim an index run holds, on the project and on every
   * sub-collection (bd tea-rags-mcp-4k9m0): the clear deletes each `<name>_v<N>`
   * generation, and one of them may be the build a live run is filling. Any
   * refusal comes before the first delete, so a refused clear drops nothing.
   */
  async clear(path: string): Promise<void> {
    const aliasCollectionName = await this.resolveCollectionForPath(path);
    const children = this.childCollectionsOf(aliasCollectionName);
    const claimedCollections = new Set<string>();
    try {
      for (const name of [aliasCollectionName, ...children.map((child) => child.collectionName)]) {
        if (!(await this.tryClaimCollection(name, "clear-index"))) throw new IndexingAlreadyInProgressError(path);
        claimedCollections.add(name);
      }
      this.modelGuard?.invalidate(aliasCollectionName);
      await this.clearClaimed(path, aliasCollectionName, children, claimedCollections);
    } finally {
      // Not stamped as settled: that instant discounts the markers of this
      // process's own finished run, and a clear writes none.
      for (const name of claimedCollections) await this.abandonClaim(name);
    }
  }

  private async clearClaimed(
    path: string,
    aliasCollectionName: string,
    children: CollectionEntry[],
    claimedCollections: Set<string>,
  ): Promise<void> {
    await this.status.clearIndex(path);
    // Drop the codegraph databases once Qdrant has released the collection.
    // Order matters: Qdrant first — if it fails, keeping the databases is safe
    // (they still shadow live collections); once it succeeds they are orphans.
    //
    // EVERY database on disk for the name, not the one named after it
    // (bd tea-rags-mcp-39xca.1): `clearIndex` deletes every `<name>_v<N>`
    // generation, and each generation has its own database. Removing only
    // `<name>.duckdb` — at most a shadow for a versioned collection — left them
    // all behind, and an index that later reclaimed a version number reopened
    // its old graph. Non-fatal when codegraph is disabled.
    if (this.codegraphPool) {
      for (const physicalCollectionName of this.codegraphPool.listCollectionGenerationNames(aliasCollectionName)) {
        await this.codegraphPool.removeCollection(physicalCollectionName);
      }
    }
    await this.clearChildCollections(children, claimedCollections);
  }

  /** The sub-collections `clear` drops with the project; none without the purger that drops them. */
  private childCollectionsOf(parentCollectionName: string): CollectionEntry[] {
    if (!this.childFootprintPurger || !this.childCollectionRegistry) return [];
    return childEntriesOf(this.childCollectionRegistry.list(), parentCollectionName);
  }

  /**
   * A project's sub-collections go with it (bd tea-rags-mcp-bp46g.6): each
   * child is purged through the footprint saga — Qdrant generations, codegraph
   * databases, per-collection stores — and its registry entry dropped, as
   * `collections remove` does for one child. A child's claim is given back right
   * before its purge: the saga owns the lock file as an artifact and refuses to
   * remove one a live process holds — this process included. It also leaves the
   * claimed set, so a run admitted on the child meanwhile keeps its own claim.
   */
  private async clearChildCollections(children: CollectionEntry[], claimedCollections: Set<string>): Promise<void> {
    const purger = this.childFootprintPurger;
    const registry = this.childCollectionRegistry;
    if (!purger || !registry) return;
    for (const child of children) {
      claimedCollections.delete(child.collectionName);
      await this.abandonClaim(child.collectionName);
      await purger.purge({ logicalName: child.collectionName, ...(child.path ? { path: child.path } : {}) });
      registry.remove(child.collectionName);
    }
  }

  /** Recompute collection stats from Qdrant and save to cache. Public for enrichment callback. */
  async refreshStats(path: string): Promise<void> {
    await this.refreshStatsOf(async () => this.resolveCollectionForPath(path));
  }

  /** `refreshStats` for a run: the run's target collection, never re-resolved from the path. */
  private async refreshRunStats(target: IndexRunTarget): Promise<void> {
    await this.refreshStatsOf(async () => target.collectionName);
  }

  private async refreshStatsOf(
    collectionOf: () => Promise<string>,
    options?: { keepRecordedFieldKeys?: boolean },
  ): Promise<void> {
    if (!this.statsCache || !this.allPayloadSignals) return;
    try {
      await this.refreshStatsByCollection(await collectionOf(), options);
    } catch (error) {
      console.error("[StatsCache] Failed to refresh collection stats:", error);
    }
  }

  /**
   * Recompute stats by collection name. Public so enrichment callback can bind to it.
   *
   * Translates the incoming `collectionName` (which may be an internal versioned
   * target like `code_v2` during forceReindex) to its public alias (`code`)
   * before writing the cache. Without this translation, callbacks fired with a
   * target write to `<target>.stats.json` — a file `get_index_metrics` never
   * reads, since it always loads `<alias>.stats.json`.
   *
   * The refresh records the current payload field keys, which is what clears a
   * schema-drift report. `keepRecordedFieldKeys` keeps the recorded ones, for a
   * refresh after a run that failed to write those fields.
   */
  async refreshStatsByCollection(collectionName: string, options?: { keepRecordedFieldKeys?: boolean }): Promise<void> {
    if (!this.statsCache || !this.allPayloadSignals) return;
    try {
      const points = await scrollAllPoints(this.qdrant, collectionName);
      const stats = computeCollectionStats(
        points,
        this.allPayloadSignals,
        this.statsAccumulators,
        CODE_LANGUAGES,
        this.gitTimePeriods,
      );
      const scoreBackground = await this.measureScoreBackground(collectionName);
      if (scoreBackground) stats.scoreBackground = scoreBackground;
      const cacheKey = await this.resolveAliasForCache(collectionName);
      const payloadFieldKeys = options?.keepRecordedFieldKeys
        ? this.statsCache.load(cacheKey)?.payloadFieldKeys
        : payloadFieldKeysOf(this.allPayloadSignals);
      if (this.recipeStatsBuilder) {
        Object.assign(
          stats,
          await this.recipeStatsBuilder.build(collectionName, points, this.statsCache.load(cacheKey)),
        );
      }
      this.statsCache.save(cacheKey, stats, payloadFieldKeys);
      this.reranker?.invalidateStats();
    } catch (error) {
      console.error("[StatsCache] Failed to refresh collection stats after chunk enrichment:", error);
    }
  }

  /**
   * Measure the collection's similarity scale — the reference search confidence
   * reads result sets against. Bounded sample, and failure is non-fatal: signal
   * stats must still be saved, confidence simply stays unavailable until the
   * next refresh succeeds.
   */
  private async measureScoreBackground(collectionName: string): Promise<ScoreBackground | undefined> {
    try {
      return computeScoreBackground(await sampleVectors(this.qdrant, collectionName, SCORE_BACKGROUND_SAMPLE));
    } catch (error) {
      console.error("[StatsCache] Failed to sample collection score background:", error);
      return undefined;
    }
  }

  /**
   * If `name` is the target of a Qdrant alias, return the alias name. Otherwise
   * return `name` unchanged. Used to keep StatsCache keyed under the public
   * alias regardless of whether the caller passed alias or internal target.
   */
  private async resolveAliasForCache(name: string): Promise<string> {
    try {
      const aliases = await this.qdrant.aliases.listAliases();
      const match = aliases.find((a) => a.collectionName === name);
      return match ? match.aliasName : name;
    } catch {
      return name;
    }
  }

  /**
   * Compute effective chunkSize based on model context window.
   *
   * - No modelInfo → return config chunkSize unchanged
   * - User didn't set INGEST_CHUNK_SIZE → use model-derived default
   * - User set INGEST_CHUNK_SIZE > defaultChunkSize → cap to defaultChunkSize.
   *   We do NOT cap to maxAllowed here: maxAllowed is the hard model ceiling,
   *   while defaultChunkSize already includes the safety factor needed to keep
   *   tokenized content under the ceiling for dense markdown / non-ASCII text.
   *   Bypassing the safety factor — as the previous "cap to maxAllowed" branch
   *   did — let chunks like 4079-char markdown overflow nomic-embed-text's
   *   2048 token window because chars/token can drop below the assumed ratio.
   * - Otherwise → keep user's chunkSize
   */
  resolveEffectiveChunkSize(modelInfo: ModelInfo | undefined): number {
    if (!modelInfo) return this.config.chunkSize;

    const maxAllowed = modelInfo.contextLength * CHARS_PER_TOKEN;
    const defaultChunkSize = Math.floor(maxAllowed * CONTEXT_SAFETY_FACTOR);

    if (!this.config.userSetChunkSize) return defaultChunkSize;
    if (this.config.chunkSize > defaultChunkSize) return defaultChunkSize;
    return this.config.chunkSize;
  }

  // ---------------------------------------------------------------------------
  // Branches of run()
  // ---------------------------------------------------------------------------

  /**
   * Scoped force (bd tea-rags-mcp-j4oww): the incremental run, with every
   * indexed file the selector picks forced into its work set and re-chunked in
   * place on the live collection. Same claim, same lock, same recovery and
   * finalize as any incremental — it IS one — and never a new collection, so a
   * narrowed force can no longer shrink the index to its selection.
   *
   * Refuses a project with no index: there is nothing to re-chunk in place, and
   * quietly turning into a first index restricted to the selection would build
   * exactly the partial collection this path exists to avoid.
   */
  /**
   * Refuse a `--languages` selection the run cannot reach (bd
   * tea-rags-mcp-34v57). The recompute reads stored points only, so the index
   * decides; a scoped force re-chunks from the tree, so a language the index
   * lacks still passes when the tree holds files of it. No index yet: the
   * downstream not-indexed error owns that case.
   */
  private async assertSelectedLanguagesPresent(
    target: IndexRunTarget,
    options: IndexOptions | undefined,
  ): Promise<void> {
    const languages = options?.languages;
    if (!languages || languages.length === 0) return;
    const recompute = isEnrichmentRecompute(options);
    if (!recompute && !rechunkSelectorOf(options)) return;
    const absolutePath = await validatePath(target.path);
    const { collectionName } = target;
    if (!(await this.qdrant.collectionExists(collectionName))) return;
    await assertRequestedLanguagesPresent(
      languages,
      SELECTABLE_LANGUAGES,
      bindLanguagePresencePorts({
        countPoints: async (collection, filter) => this.qdrant.countPoints(collection, filter),
        collectionName,
        absolutePath,
        ignorePatterns: this.config.ignorePatterns,
        customIgnorePatterns: this.config.customIgnorePatterns,
        ignoreContributions: this.config.ignoreContributions,
      }),
      { scopeToTree: !recompute },
    );
  }

  private async scopedRechunk(
    target: IndexRunTarget,
    rechunk: RechunkFileSelector,
    progressCallback?: ProgressCallback,
  ): Promise<IndexStats> {
    const stats = await this.tryIncrementalIndex(target, progressCallback, rechunk);
    if (!stats) throw new NotIndexedError(target.path);
    await this.resumePendingWorktreeSeed(target);
    return stats;
  }

  /**
   * Advance the chunk-set axes (`chunking`, `grammar`) a finished scoped force
   * covered (bd tea-rags-mcp-j4oww). Per language, the stamp moves only past
   * pending revisions whose declared scope the selection contains
   * (`advanceChunkSetStamp` — the same judgement the drift monitor renders its
   * `Run:` line from), so the run clears exactly the findings it repaired.
   */
  private stampRechunkedChunkSet(collectionName: string, rechunk: RechunkFileSelector): void {
    const registry = this.languageVersionStamper;
    const versions = this.languageCodeVersions;
    if (!registry?.get || !versions) return;
    const indexed = registry.get(collectionName)?.languageVersions ?? {};
    const stamp: Record<string, Partial<LanguageCodeVersions>> = {};
    for (const [language, current] of versions) {
      const advanced = advanceChunkSetStamp(
        language,
        indexed[language] ?? {},
        current,
        this.languageChunkSetBumpScopes.get(language),
        rechunk,
      );
      if (Object.keys(advanced).length > 0) stamp[language] = advanced;
    }
    if (Object.keys(stamp).length > 0) registry.stampLanguageVersions(collectionName, stamp);
  }

  /**
   * Incremental reindex path when an existing collection is present.
   * Returns IndexStats on success or undefined when the collection is missing
   * (caller falls back to fullIndex).
   */
  private async tryIncrementalIndex(
    target: IndexRunTarget,
    progressCallback?: ProgressCallback,
    rechunk?: RechunkFileSelector,
  ): Promise<IndexStats | undefined> {
    const { path, collectionName: aliasCollectionName, collectionRun } = target;
    const absolutePath = await validatePath(path);
    const exists = await this.qdrant.collectionExists(aliasCollectionName);
    if (!exists) return undefined;

    // Model guard before health check — the guard compares the stored model
    // NAME first, with no embed, so a wrong name is reported here rather than
    // as the health check's confusing embed() failure. It may embed the canary
    // afterwards, but only once the name already matched. A canary embed that
    // found the provider down after its recovery wait fails the run here: the
    // health check would only wait the same budget out again (bd
    // tea-rags-mcp-umatc).
    await this.modelGuard?.ensureMatch(aliasCollectionName, { failOnProviderOutage: true });
    await this.checkEmbeddingHealth();

    const overrides = await this.syncChunkingOverrides(aliasCollectionName);

    // Await recovery BEFORE the reindex (not fire-and-forget). Recovery
    // re-enriches stale/unenriched points left by prior runs; running it first
    // guarantees its payload writes land before the reindex's CompletionRunner
    // re-derives file/chunk status from countUnenriched. Fire-and-forget lost
    // that race (recovery is slower than a fast incremental run) AND recoverAll's
    // runId guard always tripped — the reindex's concurrent markStart bumped the
    // runId, so markRecoveryResult was structurally always skipped — leaving
    // degraded stuck across reindexes (tea-rags-mcp-8tp8). Sequencing recovery
    // first also makes the guard pass (no concurrent run during recovery).
    //
    // Recovery gets the PHYSICAL collection, never the alias: its codegraph
    // read opens the DuckDB file by the literal name, so the alias opens an
    // empty shadow `<alias>.duckdb`, reads zero symbols, and the applier still
    // stamps the chunks enriched — with no signals (bd tea-rags-mcp-snbzk /
    // 6goqa). Qdrant resolves aliases server-side, so recovery's Qdrant writes
    // land on the same points; everything else here stays alias-keyed.
    const recoveryPhysicalCollectionName = resolvePhysicalCollection(
      aliasCollectionName,
      await this.qdrant.aliases.listAliases(),
    );
    // A deferring provider's owed chunks come back instead of being healed
    // before any walk (bd tea-rags-mcp-fxio5); the reindex below walks their
    // files and settles them in its own deferred chunk pass.
    const deferredChunkHandoff = await this.dispatchRecovery(recoveryPhysicalCollectionName, absolutePath);

    const changeStats = await this.reindex.reindexChanges(path, progressCallback, {
      ...overrides,
      ...(deferredChunkHandoff.size > 0 ? { deferredChunkHandoff } : {}),
      ...(rechunk ? { rechunk } : {}),
      ...(collectionRun ? { collectionRun } : {}),
    });

    // Awaited, like the other two run paths: the refresh is what rewrites
    // `payloadFieldKeys`, and re-arming the reader before that write lands
    // leaves a window in which a search re-checks the OLD keys and is warned
    // about drift this run just repaired.
    await this.refreshRunStats(target);
    // A scoped force rebuilt the chunk set of its selection, which may cover
    // pending chunk-set bumps in full (bd tea-rags-mcp-j4oww). A partial run left
    // files on their old chunks, so it claims nothing.
    if (rechunk && changeStats.status === "completed") this.stampRechunkedChunkSet(aliasCollectionName, rechunk);
    // Otherwise nothing corpus-wide was rebuilt, so the stamp stays put — but the payload
    // of every CHANGED file was rewritten by the current build, so the reader
    // deserves a fresh verdict rather than the one this session already spent.
    //
    // The same name the run addressed — which for a relocated project is the
    // registry's entry, not the path hash (waj6k): the consumption set being
    // re-armed is keyed by what the reader resolved, so re-arming any other
    // name leaves the one it actually consumed still spent.
    this.driftReporter?.reset(aliasCollectionName);
    return toIndexStats(changeStats);
  }

  /**
   * A first index seeded from a sibling working tree of the same repository
   * (bd tea-rags-mcp-k8gac). `undefined` when seeding is not wired; `report`
   * alone when an ordinary first index has to run; `stats` when the run is done.
   *
   * Once `WorktreeSeedOps` has cloned the sibling's footprint the run IS the
   * ordinary incremental one: it diffs this tree against the cloned snapshot by
   * content hash and re-embeds only what differs, which is the whole saving —
   * embeddings are ~92% of a first index. Three things it would not do on its
   * own, done here:
   *
   * - **Stamp the language versions.** An incremental never stamps, and an
   *   unstamped collection reports version drift. The seed gate proved the
   *   sibling's data was built by exactly this build for every language it
   *   holds, and this run embedded everything else, so the stamp a fresh index
   *   writes is true here too.
   * - **Rebuild the git layer.** Vectors, chunker payload and the codegraph are
   *   functions of file CONTENT, which the hash match proves identical — and the
   *   cloned graph is repaired by the incremental exactly as any incremental
   *   repairs it. Git signals are not: they are read from the history reachable
   *   from THIS worktree's HEAD, which may differ from the sibling's, and age
   *   with the clock since the sibling was enriched. So the git layer is
   *   recomputed for every point, as the run's background enrichment — minutes,
   *   against the embedding hours this saves, and served from the git caches the
   *   worktrees already share by common dir.
   * - **Leave nothing behind on failure.** A run that fails over a fresh seed
   *   drops the seeded collection, so the next attempt seeds again instead of
   *   inheriting a clone that no completed run ever stamped.
   */
  private async trySeedFromWorktree(
    target: IndexRunTarget,
    options: IndexOptions | undefined,
    progressCallback?: ProgressCallback,
  ): Promise<
    { stats: IndexStats; report?: undefined } | { stats?: undefined; report: WorktreeSeedReport } | undefined
  > {
    if (!this.worktreeSeed || !this.allPayloadSignals) return undefined;
    if (options?.seedFromWorktree === false) return { report: skippedWorktreeSeed("disabled") };
    // The sibling holds what ITS runs selected; a run narrowed to other
    // extensions or patterns would inherit files it never asked for.
    if ((options?.extensions?.length ?? 0) > 0 || (options?.ignorePatterns?.length ?? 0) > 0) {
      return { report: skippedWorktreeSeed("restricted-run") };
    }

    const { path, collectionName: aliasCollectionName } = target;
    const absolutePath = await validatePath(path);
    const targetChildName = target.collectionRun?.registryExtras?.childName;
    // What the seed will owe, recorded by the clone itself on the target's
    // marker before the target is addressable — a death at any later point
    // leaves a clone the next run resumes (`resumePendingWorktreeSeed`).
    const pending: WorktreeSeedPending = {
      seededAt: new Date().toISOString(),
      languageVersions: this.languageVersionsStamp(undefined, "all"),
    };
    const attempt = await this.worktreeSeed.seed({
      targetPath: absolutePath,
      targetCollection: aliasCollectionName,
      ...(targetChildName !== undefined ? { targetChildName } : {}),
      build: this.seedBuildIdentity(this.allPayloadSignals),
      pending,
      claimSource: async (source) => this.claimSeedSource(source),
    });
    if (attempt.status === "skipped") return { report: attempt };

    let stats: IndexStats | undefined;
    try {
      stats = await this.tryIncrementalIndex(target, progressCallback);
    } catch (error) {
      await this.dropFailedSeed(path, aliasCollectionName);
      throw error;
    }
    if (!stats) {
      // The clone reported success yet no collection answers for the path —
      // index from scratch rather than trust it.
      return {
        report: {
          status: "skipped",
          reason: "no-compatible-sibling",
          rejected: [
            ...attempt.rejected,
            {
              ...attempt.source,
              reason: "clone-failed",
              detail: "the seeded collection is not visible after the clone",
            },
          ],
        },
      };
    }

    const gitRefresh = this.settleWorktreeSeed(path, absolutePath, aliasCollectionName, pending);
    return { stats: { ...stats, worktreeSeed: seededWorktreeReport(attempt, stats, gitRefresh) } };
  }

  /**
   * Finish a seed a run found still pending on its collection's marker (bd
   * tea-rags-mcp-k8gac): the process that seeded it died during the seeded
   * incremental, or during the background git rebuild. Either way the
   * collection is an unstamped clone whose points still carry the sibling's git
   * signals, and this run's incremental changed neither — so it owes the same
   * two things the seeding run owed, and does them the same way.
   */
  private async resumePendingWorktreeSeed(target: IndexRunTarget): Promise<void> {
    const { path, collectionName: aliasCollectionName } = target;
    const absolutePath = await validatePath(path);
    const pending = await readWorktreeSeedPending(this.qdrant, aliasCollectionName);
    if (!pending) return;
    this.settleWorktreeSeed(path, absolutePath, aliasCollectionName, pending);
  }

  /**
   * The two things a seed owes after its incremental run: the language-version
   * stamp it carries (the seeding build's — see `WorktreeSeedPending`; empty
   * when a `--force-enrichments` run already paid it) and the git rebuild. The
   * pending marker is cleared only once both are done.
   */
  private settleWorktreeSeed(
    path: string,
    absolutePath: string,
    collectionName: string,
    pending: WorktreeSeedPending,
  ): "background" | "not-applicable" {
    this.stampWorktreeSeed(collectionName, pending);
    this.driftReporter?.reset(collectionName);
    return this.startSeedGitRefresh(path, absolutePath, collectionName);
  }

  /** Write the stamp a pending seed carries — nothing when it carries none (already paid, or a build without versions). */
  private stampWorktreeSeed(collectionName: string, pending: WorktreeSeedPending): void {
    if (this.languageVersionStamper && Object.keys(pending.languageVersions).length > 0) {
      this.languageVersionStamper.stampLanguageVersions(collectionName, pending.languageVersions);
    }
  }

  /**
   * Pay the stamp of a seed a dead process left pending, from a
   * `--force-enrichments` run whose sync leg just completed over the clone
   * (bd tea-rags-mcp-k8gac) — the same point in the run the incremental resume
   * pays it at. Returns the pending seed, or `undefined` when there is none.
   *
   * Paid HERE, before the recompute stamps its own axes, because this is the
   * one writer that knows both facts: a seed debt is outstanding, and a newer
   * stamp is about to land. Left to the resume, the seed's stamp — the seeding
   * build's versions, every axis — would be written AFTER the recompute's and
   * roll its fresh edge axes back, so drift would demand the codegraph re-walk
   * that was just done. The resume cannot tell which axes are newer: the
   * registry records no per-axis provenance, and a resume that stamped only
   * what it rebuilt (git) would never stamp at all, which is the unstamped
   * clone the marker exists to prevent.
   *
   * The marker is rewritten with the stamp removed before anything newer is
   * stamped, so a death at any later point leaves only the git debt behind.
   *
   * A failed marker read THROWS here (`WorktreeSeedMarkerUnreadableError`),
   * where the resume defers: read as "no seed", the recompute would stamp its
   * axes over a marker still carrying the full seed stamp — the rollback above,
   * reached through a transient Qdrant error. Failing is the visible and safe
   * answer: it lands before the rebuild and before any stamp, so the retry
   * starts from the same state. Skipping only the codegraph stamp instead would
   * report success while drift kept demanding the re-walk this run had done.
   */
  private async payPendingSeedStamp(collectionName: string): Promise<WorktreeSeedPending | undefined> {
    const pending = await readWorktreeSeedPendingOrThrow(this.qdrant, collectionName);
    if (!pending) return undefined;
    if (Object.keys(pending.languageVersions).length === 0) return pending;
    this.stampWorktreeSeed(collectionName, pending);
    const paid: WorktreeSeedPending = { ...pending, languageVersions: {} };
    await markWorktreeSeedPending(this.qdrant, collectionName, paid);
    return paid;
  }

  /**
   * Whether a recompute rebuilt everything the seed's git debt covers: the git
   * layer of EVERY point. A run narrowed by `languages` leaves the other
   * languages' points on the sibling's git signals. A composition without the
   * git provider owes no rebuild at all — the seed then settles once its stamp
   * is paid, exactly as `startSeedGitRefresh` settles it.
   */
  private dischargesSeedGitDebt(selectors: readonly string[], languages: readonly string[] | undefined): boolean {
    if (languages && languages.length > 0) return false;
    const providers = this.enrichment.providerKeys;
    if (!providers.includes("git")) return true;
    return selectProviderKeys(providers, selectors).matched.includes("git");
  }

  /** What this run would stamp onto a collection it indexed from scratch — the seed gate's reference. */
  private seedBuildIdentity(allPayloadSignals: readonly PayloadSignalDescriptor[]): WorktreeSeedBuildIdentity {
    return {
      payloadFieldKeys: payloadFieldKeysOf(allPayloadSignals),
      ...(this.languageCodeVersions ? { languageCodeVersions: this.languageCodeVersions } : {}),
      ...(this.envSnapshot ? { envSnapshot: this.envSnapshot } : {}),
      embeddingModel: this.embeddings.getModel(),
      codegraphEnabled: this.codegraphPool !== undefined,
      qdrant: { embedded: this.qdrant.isEmbedded, url: this.qdrant.url },
    };
  }

  /** Best-effort: the run's own error is what the caller must see. */
  private async dropFailedSeed(path: string, collectionName: string): Promise<void> {
    try {
      await this.clear(path);
    } catch (error) {
      console.error(`[IndexingOps] could not drop the seeded collection ${collectionName} after a failed run:`, error);
    }
  }

  /**
   * Start the git rebuild of a seeded collection and tie it to the collection's
   * claim — `releaseCollectionWhenEnrichmentSettles` waits for it — so the
   * rebuild is this run's background enrichment in every respect: the call
   * returns once the index is searchable, and nothing else indexes the
   * collection until the rebuild is done.
   */
  private startSeedGitRefresh(
    path: string,
    absolutePath: string,
    collectionName: string,
  ): "background" | "not-applicable" {
    if (!this.enrichment.providerKeys.includes("git")) {
      // Nothing to rebuild, so the stamp just written was the seed's last debt.
      this.trailingEnrichment.set(collectionName, clearWorktreeSeedPending(this.qdrant, collectionName));
      return "not-applicable";
    }
    this.trailingEnrichment.set(collectionName, this.refreshSeededGitLayer(path, absolutePath, collectionName));
    return "background";
  }

  /**
   * Never rejects: a failed rebuild is reported through the terminal markers and
   * the log. The seed stays pending unless the rebuild completed, so a failed or
   * interrupted one is retried by the next run on the collection.
   */
  private async refreshSeededGitLayer(path: string, absolutePath: string, collectionName: string): Promise<void> {
    try {
      // Physical, never the alias — the recompute's run state and any codegraph
      // read address the generation by its literal name (bd tea-rags-mcp-snbzk).
      const physicalCollectionName = resolvePhysicalCollection(collectionName, await this.qdrant.aliases.listAliases());
      await this.enrichment.recomputeEnrichments(physicalCollectionName, absolutePath, ["git"]);
      await this.refreshStatsOf(async () => collectionName);
      // Every point's git layer is now this build's, not the sibling's.
      this.stampTrajectoryVersions(collectionName, ["git"]);
      this.driftReporter?.reset(collectionName);
    } catch (error) {
      console.error(`[IndexingOps] git rebuild of the seeded collection ${collectionName} failed:`, error);
      return;
    }
    await clearWorktreeSeedPending(this.qdrant, collectionName);
  }

  /**
   * Rebuild the enrichment layer over the whole index, without re-embedding.
   *
   * Three things happen in a fixed order, and each one is load-bearing:
   *
   * 1. **Guard.** A collection must already exist. Without this the sync below
   *    would index the project from scratch and pay for every embedding —
   *    precisely the cost this path exists to avoid — while still looking like
   *    a successful recompute.
   * 2. **Sync.** Chunk point ids hash file content, so a recompute against a
   *    working tree that has moved on writes payload onto ids that are no
   *    longer in the index. Qdrant treats that as a no-op, so the signals would
   *    simply vanish with no error anywhere. The sync is therefore not optional
   *    and its failure aborts the run rather than degrading it.
   * 3. **Recompute, then stats.** Percentiles and label maps are computed over
   *    the payload, so they are refreshed regardless of which providers were
   *    selected — a partial recompute still moves the distributions. The runs of
   *    both legs fire no stats callback of their own (bd tea-rags-mcp-pb435), so
   *    this refresh is owed on every way out, a failed leg included, and only
   *    after every completion the legs started has settled.
   */
  private async recomputeEnrichments(
    target: IndexRunTarget,
    selectors: readonly string[],
    languages: readonly string[] | undefined,
    progressCallback?: ProgressCallback,
  ): Promise<IndexStats> {
    const { path, collectionName: aliasCollectionName, collectionRun } = target;
    const absolutePath = await validatePath(path);
    if (!(await this.qdrant.collectionExists(aliasCollectionName))) {
      throw new NotIndexedError(path);
    }
    // Address the PHYSICAL collection, never the alias. Qdrant resolves aliases
    // server-side, so its own calls work either way — but the codegraph pool
    // opens the DuckDB file by the literal string it is handed, so the alias
    // creates a second, shadow `<alias>.duckdb` that no reader ever opens. The
    // recompute's graph writes, `cg_run_stats` included, then land in a file
    // prime does not read and the resolve breakdown looks like it vanished
    // (bd tea-rags-mcp-snbzk; same mechanism as 6goqa).
    const physicalCollectionName = resolvePhysicalCollection(
      aliasCollectionName,
      await this.qdrant.aliases.listAliases(),
    );

    // Same startup gate as the incremental and full paths, and for the same
    // reason: the sync leg deletes a changed file's old chunks BEFORE it embeds
    // the new ones, so a provider that is down at startup costs those files
    // their points and then fails anyway (bd tea-rags-mcp-umatc — a scratch
    // index went from 8 points to 2). Probing first turns that into the
    // provider's typed "unreachable" error with nothing touched.
    await this.checkEmbeddingHealth();

    // The sync leg is deliberately NOT forced: the recompute below owns the
    // forced re-extraction on this path, and forcing both meant paying for it
    // twice (bd tea-rags-mcp-6aytq).
    //
    // The recompute is the only leg that can finish the PAYLOAD job. It reads
    // the chunk set back out of the index, so it is the only one holding the
    // chunk ids a file overlay is applied through, and the only one that runs
    // the deferred chunk pass — and its own file phase re-extracts every
    // stored file with no hash gate (EnrichmentCoordinator#recomputeEnrichments
    // → FilePhase#onBatch → the provider's streamFileBatch). For the Qdrant
    // payload that re-extraction is a rebuild. For the providers' PERSISTED
    // STORE rows (codegraph's DuckDB edges) it is NOT: the recompute's store
    // writes are additive, so a stale row written by older resolver code
    // survives every recompute on an unchanged file (bd tea-rags-mcp-cneu7,
    // live on taxdome 2026-09-21 — phantom method edges outlived two
    // `--force-enrichments codegraph` runs). The coordinator therefore runs a
    // FORCED provider repair — the diffing write path — for the selected store
    // providers before its own scroll and heal, which reinstates the duplicate
    // pass-1 the 6aytq measurement objected to: that cost is the price of
    // actually retiring stale edges.
    //
    // Measured on taxdome 2026-08-14 17:30, `--force-enrichments codegraph
    // --languages typescript`: the forced repair ran pass-1 over 10,621 files
    // and pass-2 over all of them, reached ALL_COMPLETE at +225.0s having
    // written payload to `matchedFiles: 0`, and the recompute then started its
    // own pass-1 from zero at +262s — 113s+ of pure duplication, and the run's
    // 330s budget was gone before the leg that writes payload could finish.
    //
    // The sync keeps its ORDINARY drift repair (unchanged, hash-diffed), which
    // is what still heals a provider store that fell behind — including rows for
    // eligible files carrying no chunks, the one set the recompute cannot see.
    //
    // It DOES carry the chunking overrides every other sync carries: a file the
    // tree changed is re-chunked here, and chunked at another size its
    // boundaries — and point ids — would disagree with every other file's.
    //
    // And it leaves the SELECTED providers to the recompute (bd
    // tea-rags-mcp-b4drg). The forced repair above walks every eligible file of
    // the recompute's languages — chunkless ones included — and its run
    // finalizes and completes the collection, so the sync leg's own work for
    // those providers was pure duplication: on taxdome 2026-10-09 their
    // per-file extraction of 2.9k changed files, fileFinalize 56 s, the
    // codegraph heal over 16,228 files 17 s, chunkMarkers 26 s and the
    // co-change rebuild, all redone a minute later. Non-selected providers
    // (git under `--force-enrichments codegraph`) keep their ordinary
    // incremental here, since nothing else will touch them; deletions still
    // reach every provider's hook, and the repair's orphan prune still runs —
    // the selector-forced repair prunes nothing. A path the recompute's
    // `--languages` would not reach (a changed doc, a drifted file of another
    // language) no longer declines the deferral: the sync leg collects it into
    // `handedOverRelPaths`, and the recompute below admits it by name (bd
    // tea-rags-mcp-zdg3y — on taxdome 11 changed `.md` files reinstated the
    // whole double pass). `ReindexPipeline#settleRecomputeDeferral` owns the
    // details, including why skipping the collection completion here loses
    // nothing if the recompute throws.
    const handedOverRelPaths = new Set<string>();
    let changeStats: ChangeStats;
    let pendingSeed: WorktreeSeedPending | undefined;
    let enrichmentMetrics: IndexStats["enrichmentMetrics"];
    let enrichmentDurationMs: number;
    try {
      changeStats = await this.reindex.reindexChanges(path, progressCallback, {
        ...(await this.syncChunkingOverrides(aliasCollectionName)),
        recomputeDeferral: { selectors, languages: languages ?? [], handedOverRelPaths },
        ...(collectionRun ? { collectionRun } : {}),
      });
      // A seed a dead process left pending (bd tea-rags-mcp-k8gac): its stamp is
      // paid now, ahead of the recompute's own — see `payPendingSeedStamp`.
      pendingSeed = await this.payPendingSeedStamp(aliasCollectionName);
      const startedAt = Date.now();
      enrichmentMetrics = await this.enrichment.recomputeEnrichments(
        physicalCollectionName,
        absolutePath,
        selectors,
        languages,
        handedOverRelPaths,
      );
      enrichmentDurationMs = Date.now() - startedAt;
    } catch (error) {
      await this.enrichment.whenCompletionsSettled(physicalCollectionName);
      // The recompute is what would have written the missing fields, so the
      // statistics move and the recorded field keys stay: the drift is still there.
      await this.refreshStatsOf(async () => aliasCollectionName, { keepRecordedFieldKeys: true });
      throw error;
    }
    const statsRefreshStartedAt = Date.now();
    await this.refreshRunStats(target);
    if (enrichmentMetrics) {
      // A full collection scroll, and no enrichment run times it (bd tea-rags-mcp-pb435).
      const statsRefresh = Date.now() - statsRefreshStartedAt;
      enrichmentMetrics = {
        ...enrichmentMetrics,
        stepDurationsMs: { ...enrichmentMetrics.stepDurationsMs, statsRefresh },
      };
    }
    // The recompute rebuilt EDGES for every point of the selected languages and
    // nothing else — point ids never moved — so only the two edge axes may
    // advance. Claiming `grammar` / `chunking` here would silence a hint that
    // is still true. A git-only recompute touches no language layer at all.
    if (selectors.some(isCodegraphSelector)) {
      // The recompute re-extracted the whole graph — the same claim a full run
      // makes via recordRegistryEntry's codegraphEnabled. Stamping here is
      // what heals a legacy entry that predates the dedicated field: its
      // call-time composition drops the codegraph tools until this runs
      // (bd tea-rags-mcp-5m8g3).
      this.codegraphEnabledStamper?.stampCodegraphEnabled(aliasCollectionName);
      this.stampLanguageVersions(aliasCollectionName, languages, "codegraph");
    }
    // A provider's algorithm stamp claims EVERY point: a run narrowed by
    // language left the others on the values an older algorithm wrote.
    if (!languages || languages.length === 0) this.stampTrajectoryVersions(aliasCollectionName, selectors);
    // A git rebuild of every point is the rest of what the seed owed, so the
    // next incremental must not redo it. Anything narrower leaves it pending.
    if (pendingSeed && this.dischargesSeedGitDebt(selectors, languages)) {
      await clearWorktreeSeedPending(this.qdrant, aliasCollectionName);
    }
    // Keyed by the LOGICAL name a search request resolves to, never the
    // physical target resolved above: the reporter's consumption set and the
    // registry entry are both addressed that way, so re-arming or stamping the
    // physical name would clear and claim entries nobody ever recorded.
    this.driftReporter?.reset(aliasCollectionName);

    // Report the RECOMPUTE's own numbers, not the sync's. The sync leg is a
    // near-no-op here, so inheriting its (empty) enrichment fields would state
    // that nothing was enriched on a pass whose entire purpose was enriching.
    return {
      ...toIndexStats(changeStats),
      enrichmentStatus: "completed",
      enrichmentDurationMs,
      enrichmentMetrics,
    };
  }

  private async fullIndex(
    target: IndexRunTarget,
    options: IndexOptions | undefined,
    progressCallback?: ProgressCallback,
  ): Promise<IndexStats> {
    await this.checkEmbeddingHealth();
    const modelInfo = await this.resolveModelInfo();
    const effectiveChunkSize = this.resolveEffectiveChunkSize(modelInfo);
    const result = await this.indexing.indexCodebase(target.path, options, progressCallback, {
      chunkSize: effectiveChunkSize,
      modelInfo,
    });
    await this.refreshRunStats(target);
    // A first index or a force rebuilds the chunk set AND the enrichment layer
    // from scratch, so every axis is genuinely current afterwards. This is the
    // only path that may advance `grammar` / `chunking`.
    //
    // The run's target, resolved by `run` the way the pipeline resolves, not
    // hashed — even though this run CREATES the collection: for a path nothing
    // has registered the two agree on the hash, and for a relocated project both
    // land on the entry the run actually rewrote (bd tea-rags-mcp-dxa9w).
    const aliasCollectionName = target.collectionName;
    this.stampLanguageVersions(aliasCollectionName, options?.languages, "all");
    this.stampTrajectoryVersions(aliasCollectionName, ["all"]);
    this.driftReporter?.reset(aliasCollectionName);
    return result;
  }

  /**
   * Record the algorithm version of every provider `selectors` names
   * (bd tea-rags-mcp-xi2r9). Called only by a run that rebuilt those providers
   * for EVERY point — a first index or force, an un-narrowed recompute, a
   * seeded collection's git rebuild — so the stamp's claim holds.
   */
  private stampTrajectoryVersions(collectionName: string, selectors: readonly string[]): void {
    if (!this.trajectoryVersionStamper) return;
    const rebuilt = selectProviderKeys([...this.trajectoryAlgorithmVersions.keys()], selectors).matched;
    if (rebuilt.length === 0) return;
    const stamp: Record<string, number> = {};
    for (const key of rebuilt) stamp[key] = this.trajectoryAlgorithmVersions.get(key) as number;
    this.trajectoryVersionStamper.stampTrajectoryVersions(collectionName, stamp);
  }

  /**
   * Record which build produced this index, for the languages the run covered
   * (bd tea-rags-mcp-frwka). `scope` is the run mode, not a preference: a
   * recompute may only claim the axes it actually rebuilt.
   *
   * No `languages` selector means the run covered everything the build
   * supports. Stamping absent languages is harmless — the comparison is
   * restricted to languages the index actually holds — and it is what lets a
   * later `--force` on a project that gains a new language start from a
   * truthful stamp.
   */
  private stampLanguageVersions(
    collectionName: string,
    languages: readonly string[] | undefined,
    scope: "all" | "codegraph",
  ): void {
    if (!this.languageVersionStamper) return;
    const stamp = this.languageVersionsStamp(languages, scope);
    if (Object.keys(stamp).length > 0) this.languageVersionStamper.stampLanguageVersions(collectionName, stamp);
  }

  /** The stamp {@link stampLanguageVersions} writes — empty when this build declares no versions. */
  private languageVersionsStamp(
    languages: readonly string[] | undefined,
    scope: "all" | "codegraph",
  ): Record<string, Partial<LanguageCodeVersions>> {
    const versions = this.languageCodeVersions;
    const stamp: Record<string, Partial<LanguageCodeVersions>> = {};
    if (!versions) return stamp;
    const selected = languages && languages.length > 0 ? languages : [...versions.keys()];
    for (const language of selected) {
      const current = versions.get(language);
      if (!current) continue;
      stamp[language] =
        scope === "all" ? { ...current } : { walker: current.walker, codegraphSchema: current.codegraphSchema };
    }
    return stamp;
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Pre-indexing embedding health probe. Retries on failure with a short pause
   * between attempts: the probe can be starved of an event-loop tick by a busy
   * synchronous burst and fail even though the provider is reachable, and the
   * pause yields the loop so the retry succeeds. A genuinely-down provider
   * fails every attempt and the last typed error (e.g. `OllamaUnavailableError`)
   * propagates to abort indexing exactly as before.
   */
  private async checkEmbeddingHealth(): Promise<void> {
    // "embed-warmup" stage (csyve) — time the whole probe (incl. retries) on
    // both the success and failure exit so the stage summary can confirm or
    // rule out a cold-model warmup as the source of the setup-window swing.
    // finally only records the measurement; control flow is unchanged.
    const warmupStart = Date.now();
    try {
      const attempts = Math.max(1, this.healthCheckRetryAttempts);
      let lastError: unknown;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
          await this.embeddings.embed("health");
          return;
        } catch (error) {
          // The provider already waited the operator's recovery budget out
          // before giving up; probing again restarts that wait and multiplies
          // the budget by the attempt count (bd tea-rags-mcp-umatc). The retry
          // loop exists for a probe starved of an event-loop tick, which fails
          // at once and reports no wait.
          if (isProviderRecoveryWaitSpent(error)) throw error;
          lastError = error;
          if (attempt < attempts) {
            await new Promise((resolve) => setTimeout(resolve, this.healthCheckRetryDelayMs));
          }
        }
      }
      throw lastError;
    } finally {
      pipelineLog.addStageTime("embed-warmup", Date.now() - warmupStart);
    }
  }

  private async resolveModelInfo(): Promise<ModelInfo | undefined> {
    try {
      return await this.embeddings.resolveModelInfo?.();
    } catch {
      return undefined;
    }
  }

  /**
   * What every sync of an EXISTING collection hands the pipeline, so a file it
   * re-chunks gets the size a full index gave every other file: the model's
   * info and the chunk size derived from it (`resolveEffectiveChunkSize`).
   * The one place the pair is built — the incremental run, the
   * `--force-enrichments` sync leg and the deprecated explicit reindex all take
   * it from here, because a sync that fell back to `config.chunkSize` chunked
   * its changed files at another size than the rest of the index.
   */
  private async syncChunkingOverrides(
    collectionName: string,
  ): Promise<{ chunkSize: number; modelInfo: ModelInfo | undefined }> {
    const modelInfo = await this.resolveOrBackfillModelInfo(collectionName);
    return { chunkSize: this.resolveEffectiveChunkSize(modelInfo), modelInfo };
  }

  /**
   * The chunker config the next sync of `collectionName` would chunk a changed
   * file with — the size {@link syncChunkingOverrides} derives — for a reader
   * that chunks like ingest without indexing (the working-tree chunk layer,
   * bd tea-rags-mcp-xi2r9.3). Read-only: a marker without `modelInfo` is
   * resolved live and NOT backfilled, because that reader must never write to
   * the shared index.
   */
  async resolveChunkerConfig(collectionName: string): Promise<ChunkerConfig> {
    const modelInfo = (await this.readMarkerModelInfo(collectionName)) ?? (await this.resolveModelInfo());
    const chunkSize = this.resolveEffectiveChunkSize(modelInfo);
    const { chunkOverlap, collectionContentType } = this.config;
    return {
      chunkSize,
      chunkOverlap,
      maxChunkSize: chunkSize,
      ...(collectionContentType ? { collectionContentType } : {}),
    };
  }

  /**
   * Try existing marker first to skip the Ollama round-trip. Fall back to a
   * live resolve and backfill the marker so subsequent runs are free.
   */
  private async resolveOrBackfillModelInfo(collectionName: string): Promise<ModelInfo | undefined> {
    const fromMarker = await this.readMarkerModelInfo(collectionName);
    if (fromMarker) return fromMarker;
    const live = await this.resolveModelInfo();
    if (live) await this.backfillMarkerModelInfo(collectionName, live);
    return live;
  }

  private async readMarkerModelInfo(collectionName: string): Promise<ModelInfo | undefined> {
    try {
      const point = await this.qdrant.getPoint(collectionName, INDEXING_METADATA_ID);
      if (!point?.payload) return undefined;
      const marker = parseMarkerPayload(point.payload);
      return marker.modelInfo;
    } catch {
      return undefined;
    }
  }

  private async backfillMarkerModelInfo(collectionName: string, modelInfo: ModelInfo): Promise<void> {
    try {
      await this.qdrant.setPayload(collectionName, { modelInfo }, { points: [INDEXING_METADATA_ID] });
    } catch {
      // Non-fatal: backfill failure should not block indexing
    }
  }

  private async dispatchRecovery(
    physicalCollectionName: PhysicalCollectionName,
    absolutePath: string,
  ): Promise<DeferredChunkRecoveryHandoff> {
    // Awaited, best-effort. runRecovery is cheap when there's no work:
    // recoverFileLevel/recoverChunkLevel short-circuit on empty scroll, so the
    // healthy path pays only a couple of lightweight count/scroll calls. When
    // there IS stale unenriched state, awaiting pays the one-time recovery cost
    // up front so the following reindex finalizes on clean counts. No disk-based
    // completion flag — the collection itself is the only source of truth, so an
    // incremental reindex with 0 changes still triggers recovery for state left
    // by prior runs. Recovery failure is logged but never blocks the reindex —
    // it is best-effort, and the reindex's own enrichment still runs.
    //
    // The result is the chunks recovery handed to the reindex instead of
    // healing them (bd tea-rags-mcp-fxio5): a deferring provider's chunk signals
    // need the walker's line map, which only the run's own repair walk writes.
    // No recovery configured, or a failed one, hands nothing off.
    try {
      return (await this.enrichment.runRecovery(physicalCollectionName, absolutePath)) ?? new Map();
    } catch (error) {
      console.error("[IndexingOps] pre-reindex enrichment recovery failed (continuing with reindex):", error);
      return new Map();
    }
  }
}

/**
 * The payload keys a stats refresh records for this build. One definition for
 * the writer (`refreshStatsByCollection`) and for the seed gate that compares a
 * sibling's recorded keys against it, so the two can never disagree.
 */
function payloadFieldKeysOf(signals: readonly PayloadSignalDescriptor[]): string[] {
  return [...signals.map((d) => d.key), "navigation"];
}

/** A first index that ran without a seed, and why. */
function skippedWorktreeSeed(reason: "disabled" | "restricted-run"): WorktreeSeedReport {
  return { status: "skipped", reason, rejected: [] };
}

/**
 * The report of a seeded first index, from the incremental run over it. A file
 * of the sibling's snapshot was copied verbatim unless this run re-embedded it
 * (modified) or dropped it (deleted, newly ignored).
 */
function seededWorktreeReport(
  attempt: Extract<WorktreeSeedAttempt, { status: "seeded" }>,
  stats: IndexStats,
  gitRefresh: "background" | "not-applicable",
): WorktreeSeedReport {
  const change = stats.changeDetails;
  const modified = change?.filesModified ?? 0;
  const removed = (change?.filesDeleted ?? 0) + (change?.filesNewlyIgnored ?? 0);
  return {
    status: "seeded",
    source: attempt.source,
    filesCopied: Math.max(0, attempt.sourceFiles - modified - removed),
    filesIndexed: (change?.filesAdded ?? 0) + modified,
    filesRemoved: removed,
    gitRefresh,
    rejected: attempt.rejected,
  };
}

function toIndexStats(changeStats: ChangeStats): IndexStats {
  return {
    filesScanned: changeStats.filesAdded + changeStats.filesModified + changeStats.filesDeleted,
    filesIndexed: changeStats.filesAdded + changeStats.filesModified,
    chunksCreated: changeStats.chunksAdded,
    durationMs: changeStats.durationMs,
    // The pipeline downgrades to "partial" when a delete failed; hardcoding
    // "completed" here reported a clean run over stale chunks (bd tea-rags-mcp-6l1w6).
    status: changeStats.status,
    errors: [],
    enrichmentStatus: changeStats.enrichmentStatus,
    enrichmentDurationMs: changeStats.enrichmentDurationMs,
    enrichmentMetrics: changeStats.enrichmentMetrics,
    migrations: changeStats.migrations,
    ...(changeStats.filesRouted !== undefined ? { filesRouted: changeStats.filesRouted } : {}),
    ...(changeStats.runtimeSkippedFiles ? { runtimeSkippedFiles: changeStats.runtimeSkippedFiles } : {}),
    changeDetails: {
      filesAdded: changeStats.filesAdded,
      filesModified: changeStats.filesModified,
      filesDeleted: changeStats.filesDeleted,
      filesNewlyIgnored: changeStats.filesNewlyIgnored,
      filesNewlyUnignored: changeStats.filesNewlyUnignored,
      chunksAdded: changeStats.chunksAdded,
      chunksDeleted: changeStats.chunksDeleted,
      filesRetried: changeStats.filesRetried,
      ...(changeStats.filesSkippedDueToDeleteFailure
        ? { filesSkippedDueToDeleteFailure: changeStats.filesSkippedDueToDeleteFailure }
        : {}),
      ...(changeStats.filesFailedToDelete ? { filesFailedToDelete: changeStats.filesFailedToDelete } : {}),
      ...(changeStats.filesRechunked !== undefined ? { filesRechunked: changeStats.filesRechunked } : {}),
      ...(changeStats.filesHolesRepaired ? { filesHolesRepaired: changeStats.filesHolesRepaired } : {}),
    },
  };
}

/**
 * Whether a `forceEnrichments` selector rebuilds the codegraph layer, and so
 * whether the language version stamp's edge axes may advance. `all` counts;
 * the family is matched by prefix so `codegraph.symbols` (and any future
 * sub-key) is covered without a second list to keep in sync.
 */
function isCodegraphSelector(selector: string): boolean {
  return selector === "all" || selector === "codegraph" || selector.startsWith("codegraph.");
}

/** What an index operation is doing, as its indexing lock tells whoever finds the collection held. */
function describeIndexOperation(options: IndexOptions | undefined): string {
  if (isEnrichmentRecompute(options)) return "force-enrichments";
  if (rechunkSelectorOf(options)) return "force-rechunk-scoped";
  if (options?.forceReindex) return "force-reindex";
  return "index-codebase";
}
