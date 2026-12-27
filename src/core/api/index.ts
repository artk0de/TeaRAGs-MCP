/**
 * API barrel — unified entry point for all api/ exports.
 *
 * External consumers import from here. Internal structure is hidden.
 *
 * Two surfaces leave the api module (bd tea-rags-mcp-89k7k.22): the CONTRACT
 * surface is `public/index.ts` (cli/mcp), and THIS barrel is the ASSEMBLY
 * surface — the composition root's entrypoint. Bootstrap (and cli commands
 * that construct ops with bare clients) import runtime pieces from here;
 * `createApp` itself lives in `internal/app-factory.ts`, next to the
 * composition it wires.
 */

// Public contract types (the factory is assembly — see internal/app-factory.ts)
export { createApp } from "./internal/app-factory.js";
export type { AppDeps } from "./internal/app-factory.js";
export type { App } from "./public/app.js";
export type {
  // Explore DTOs
  CollectionRef,
  TypedFilterParams,
  SemanticSearchRequest,
  HybridSearchRequest,
  RankChunksRequest,
  ExploreCodeRequest,
  SearchResult,
  ExploreResponse,
  SignalDescriptor,
  PresetDescriptors,
  // Project rules DTOs (find_recipe)
  FindRecipeRequest,
  FindRecipeResult,
  NoRecipeReason,
  RecipeAnswer,
  RecipeMatch,
  // Ingest DTOs
  IndexOptions,
  IndexStats,
  IndexStatus,
  ChangeStats,
  ProgressCallback,
  // Collection DTOs
  CreateCollectionRequest,
  DocumentMetadataSchema,
  CollectionInfo,
  // Document DTOs
  AddDocumentsRequest,
  DeleteDocumentsRequest,
} from "./public/dto/index.js";

// Internal exports for bootstrap/MCP (not part of App contract)
export { SchemaBuilder } from "./internal/infra/schema-builder.js";
export {
  createComposition,
  enrichmentAlgorithmVersions,
  fullRegistryPayloadSignalTreeRecompute,
} from "./internal/composition.js";
export type { CompositionResult } from "./internal/composition.js";

// App-layer ops composition (bd tea-rags-mcp-0qaht.12): construction of the
// ops createApp delegates to, plus the codegraph-off empty-report builders,
// lives in the composition root. public/app.ts reaches them through the
// composition module; bootstrap constructs them here for DI.
export {
  composeAppOps,
  emptyCochangeResult,
  emptyArchitectureReport,
  emptyOntologyReport,
  emptyReviewChangesResult,
  resolveLanguageCapabilities,
  unjudgedPlannedArchitectureEdges,
  unplannedArchitectureRestructure,
  unsimulatedArchitectureRestructure,
} from "./internal/composition.js";
export type { AppOpsComposition, AppOpsDeps } from "./internal/composition.js";

// Internal exports needed by bootstrap/factory.ts for DI wiring
export { ExploreFacade } from "./internal/facades/explore-facade.js";
export type { ExploreFacadeDeps } from "./internal/facades/explore-facade.js";
export type {
  CollectionEmbeddingBinding,
  CollectionEmbeddingsRequest,
  CollectionEmbeddingsResolver,
} from "./internal/collection-embeddings.js";
export { IngestFacade } from "./internal/facades/ingest-facade.js";
export type { IngestFacadeDeps } from "./internal/facades/ingest-facade.js";
export { GraphFacade } from "./internal/facades/graph-facade.js";
export type { GraphFacadeDeps } from "./internal/facades/graph-facade.js";
export { ReviewFacade, validateReviewChangesRequest } from "./internal/facades/review-facade.js";
export type { ReviewFacadeDeps } from "./internal/facades/review-facade.js";
// Ops/facade handler types AppDeps references — internal/app-factory.ts
// imports them from this barrel instead of deep internal paths. The four classes below are
// exported as runtime symbols (bootstrap constructs them), which carries the
// type side too; CollectionOps/DocumentOps are type-only here because their
// construction lives inside composeAppOps.
export type { CollectionOps } from "./internal/ops/collection-ops.js";
export type { DocumentOps } from "./internal/ops/document-ops.js";
export { DocDriftQuery, workingTreeDocTargetTree } from "./internal/ops/doc-drift-ops.js";
export { NamingLexiconOps } from "./internal/ops/naming-lexicon-ops.js";
export { OntologyReportOps, ontologyLanguageProfiles } from "./internal/ops/ontology-report-ops.js";
export { RecipeOps } from "./internal/ops/recipe-ops.js";
export { ProjectCollectionsIndexOps } from "./internal/ops/project-collections-index-ops.js";
export { ProjectCollectionsStatusOps } from "./internal/ops/project-collections-status-ops.js";
export { ProjectRegistryOps } from "./internal/ops/project-registry-ops.js";
export { ProjectConfigOps } from "./internal/ops/project-config-ops.js";
export type { ProjectConfigInitDeps, ProjectConfigInitResult } from "./internal/ops/project-config-ops.js";
// `tea-rags boundaries` (bd tea-rags-mcp-r8hme.55.9): the linter adapters load on first use.
export { BOUNDARY_DRAFT_FILE, BoundaryLinterOps } from "./internal/ops/boundary-linter-ops.js";
export { requireBoundaryDraft } from "./internal/ops/boundary-draft-read.js";
export { describeUnfinishedCodegraph } from "./internal/ops/boundary-graph-readiness.js";
export { isInGitRepository, resolveBoundaryProjectRoot } from "./internal/ops/boundary-project-root.js";
export { WORKING_TREE_GRAPH_BUILDING_REASON } from "./internal/infra/working-tree-graph-cache.js";
export type { BoundaryDraft, BoundaryLinterCheck, BoundaryLinterSync } from "./internal/ops/boundary-linter-ops.js";
export {
  SUGGEST_MIN_AGENT_FILES,
  SUGGEST_MIN_DOC_FILES,
  SUGGEST_MIN_MAJORITY_SHARE,
  SUGGEST_MIN_SPLIT_SHARE,
  SUGGEST_MIN_TEST_FILES,
  suggestCollections,
  type CollectionSuggestion,
  type SuggestInputFile,
} from "./internal/ops/collection-suggest-ops.js";
// The project-config reader: cli index commands read a project's
// `.tea-rags/config.yml` before they fork or run (bd tea-rags-mcp-fl2q.1.4).
export { ProjectConfigDir } from "../adapters/filesystem/project-config-dir.js";
export {
  buildGitChildProcessEnv,
  // CLI default-branch autodetect.
  detectDefaultBranch,
  resolveGitExecutable,
} from "../adapters/vcs/index.js";
export {
  CollectionsYamlEditor,
  type CollectionDeclarationInput,
  type CollectionDeclarationPatch,
} from "../adapters/filesystem/collections-yaml-editor.js";
export { OptimizerRecoveryOps } from "./internal/ops/optimizer-recovery-ops.js";
export { TracePathOps } from "./internal/ops/trace-path-ops.js";
export { WorktreeOps } from "./internal/ops/worktree-ops.js";
export { ResidualResolutionOps } from "./internal/ops/residual-resolution-ops.js";
export type { ResidualResolutionConfig } from "./internal/ops/residual-resolution-ops.js";
export { RESIDUAL_MODELS } from "../domains/trajectory/codegraph/residual/residual-model-provider-factory.js";
export { calibrationAccuracy } from "../domains/trajectory/codegraph/residual/residual-calibration.js";
export type { ResidualCalibrationReport } from "../domains/trajectory/codegraph/residual/residual-calibration.js";
export { RecipeMissStore } from "../adapters/filesystem/recipe-miss-store.js";
export { listRecipeMisses, type RecipeMissReport } from "./internal/ops/recipe-miss-ops.js";
export { unmatchedRecipePathsIn } from "./internal/ops/recipe-path-check.js";
export { validateRecipeSource, type RecipeValidationResult } from "./internal/ops/recipe-validation.js";
export {
  validateProjectTermsSource,
  type ProjectTermsValidationResult,
} from "./internal/ops/project-terms-validation.js";
export { ReviewChangesOps } from "./internal/ops/review-changes-ops.js";
export type { ReviewChangesOpsDeps } from "./internal/ops/review-changes-ops.js";
export { MarkdownDocSectionSplitter } from "./internal/ops/markdown-doc-section-splitter.js";
export type { ReviewEdgeExtractionDeps } from "./internal/ops/review-edge-overlay.js";
export { createNamingReviewExtractor } from "./internal/ops/naming-review-extraction.js";
export { createPathCollectionResolver } from "./internal/collection-resolver.js";
export type { PathCollectionResolver } from "./internal/collection-resolver.js";
// Path→collection resolution and the worktree query helpers moved off the
// public barrel (bd tea-rags-mcp-89k7k.22): runtime logic, reached by cli
// through this assembly surface.
export { resolveBaseIndexEntry, resolveCollection, resolveWorkingTree } from "./internal/collection-resolver.js";
export { orphanPredicateOf } from "./internal/search-target-resolver.js";
export type { DeclaredCollectionsReader } from "./internal/search-target-resolver.js";
export { listWorktreeInfos, toWorktreeInfo, worktreeInfoForPath } from "./internal/ops/worktree-ops.js";
export { readPayloadFileCommitCounts } from "./internal/infra/payload-file-commit-count-reader.js";
export { readPayloadSymbolIsTest } from "./internal/infra/payload-symbol-is-test-reader.js";
export { readPayloadSymbolSignatures } from "./internal/infra/payload-symbol-signature-reader.js";
export { readPayloadFileMaintenanceSignals } from "./internal/infra/payload-file-maintenance-signal-reader.js";
export { readPayloadRecipes } from "./internal/infra/payload-recipe-reader.js";
export { RequestScopedFileFactsReader } from "./internal/infra/payload-file-facts-reader.js";
export {
  readPayloadImportSpecifiers,
  readPayloadIndexedFileImports,
} from "./internal/infra/payload-import-specifier-reader.js";
export {
  scheduleWorkingTreeGraphSweep,
  WORKING_TREE_GRAPH_BUILD_TIMEOUT_MS,
  WorkingTreeGraphCache,
  type WorkingTreeGraphCodegraphRuntime,
} from "./internal/infra/working-tree-graph-cache.js";
export { createWorkingTreeDeltaSignalSource } from "./internal/infra/working-tree-delta-signals.js";
export { IndexHistoryAnchorResolver } from "./internal/infra/index-history-anchor.js";
export {
  createWorkingTreeGitSignalSource,
  type WorkingTreeGitSignalConfig,
} from "./internal/infra/working-tree-git-signals.js";
export {
  createWorkingTreeGitSignalStore,
  scheduleWorkingTreeGitSignalSweep,
} from "./internal/infra/working-tree-git-signal-store.js";
export { InputValidationError, CollectionNotProvidedError } from "./public/errors.js";
// llama.cpp binary install + discovery — `tea-rags llama-server install` and
// every llama-server consumer that needs the binary path.
export {
  benchPoolThroughput,
  chooseInstanceCount,
  createLlamaServerPoolBenchEmbed,
  defaultPoolBenchMaxInstances,
  detectLlamaServerBackend,
  downloadLlamaServer,
  findLlamaServerLocalGgufImport,
  importLlamaServerLocalGguf,
  readLlamaServerLocalGgufImports,
  removeLlamaServerLocalGgufImportEntry,
  type LlamaServerLocalGgufImport,
  LLAMA_SERVER_POOL_LAUNCH_DEFAULTS,
  LlamaServerAutostartCommandError,
  LlamaServerAutostartUnsupportedPlatformError,
  LlamaServerModelInUseError,
  LlamaServerPoolProvisioner,
  LlamaServerPools,
  type LlamaServerPoolThroughputSample,
  productionLlamaServerPoolProvisionerDeps,
  productionLlamaServerPoolsDeps,
  readLlamaServerPoolRecords,
  resolveLlamaServerBinary,
  type LlamaServerBackend,
  type LlamaServerPoolRecord,
  type LlamaServerPoolsDeps,
  type LlamaServerPoolStatus,
  productionLlamaServerPoolDispatcher,
  type LlamaServerPoolDispatcher,
  type LlamaServerPoolProvisionEvent,
} from "../adapters/llama-server/index.js";
// `tea-rags llama-server status` reads each instance's sleep state from `/props`.
export { fetchLlamaServerProps } from "../adapters/embeddings/llama-server/props.js";

// ── Adapter runtime and types cli and bootstrap consume ──
// Not on the contract barrel: `api/public` imports `contracts/` and
// `primitives/` only, apart from type-only imports of `core/types.ts`
// (bd tea-rags-mcp-r8hme.55.12).
export type { EmbeddingProvider } from "../adapters/embeddings/base.js";
export { EmbeddingProviderFactory } from "../adapters/embeddings/factory.js";
// GGUF weights from the Ollama registry — `tea-rags llama-server fetch-model`.
export {
  downloadVerifiedGguf,
  parseOllamaModelReference,
  resolveOllamaRegistryGguf,
  type OllamaRegistryGgufSource,
} from "../adapters/embeddings/ollama-registry/gguf-source.js";
export { readGgufContextLength } from "../adapters/embeddings/llama-server/gguf-metadata.js";
export { DEFAULT_OLLAMA_EMBEDDING_MODEL } from "../adapters/embeddings/ollama.js";
// Pinned Hugging Face GGUFs and the language → model table — `fetch-model`, `choose-model`.
export {
  downloadEmbeddingModelGguf,
  EMBEDDING_MODEL_CATALOG,
  type EmbeddingModelCatalogEntry,
} from "../adapters/embeddings/model-catalog.js";
export { selectEmbeddingModelForLanguages } from "../adapters/embeddings/model-choice.js";
// Prebuilt rustc call-site driver + its pinned toolchain — `tea-rags rustc-driver install|status`.
export {
  downloadRustcDriverRelease,
  installRustcDriverToolchain,
  RUSTC_DRIVER_TOOLCHAIN_PIN,
  rustcDriverInstallStatus,
  type RustcDriverInstallStatus,
} from "../adapters/rustc-driver/release-download.js";
export { QdrantManager } from "../adapters/qdrant/client.js";
export { resolveQdrantUrl } from "../adapters/qdrant/embedded/daemon.js";
// `tea-rags qdrant recover` renders an optimizer error that survived the
// recreation (bd tea-rags-mcp-ye5o).
export { QdrantOptimizerErrorPersistsError, QdrantUnavailableError } from "../adapters/qdrant/errors.js";
// The one definition of "chunk points only" — every CLI chunk count passes it
// to countPoints so it agrees with get_index_status (bd tea-rags-mcp-39xca.16).
export { chunkPointsFilter } from "../adapters/qdrant/service-points.js";
// `resolveCollectionName` is deliberately NOT here: a consumer that hashes a
// path bypasses the registry and addresses a collection a relocated project no
// longer uses (bd tea-rags-mcp-dxa9w). Consumers take the path→collection resolver.
export { validatePath } from "../adapters/filesystem/path-canonicalization.js";

// ── Composition-root domain surface (bd tea-rags-mcp-k7kmu C5, h4a H2a) ──
// `domain-boundaries.md`: bootstrap reaches domain modules only through this
// barrel. Each section re-exports from the domain's FACADE, never a deep path;
// names are unchanged. Pinned by tests/bootstrap/bootstrap-import-direction.test.ts.

// maintenance/drift — the index drift monitors the reporter is built from
export {
  CommitDriftMonitor,
  EnvDriftMonitor,
  IndexDriftReporter,
  LanguageVersionDriftMonitor,
  renderRecomputeCommand,
  SchemaDriftMonitor,
  StatsContractDriftMonitor,
  TrajectoryVersionDriftMonitor,
} from "../domains/maintenance/drift/index.js";

// language — symbol collection and the native capability table
export {
  collectSymbols,
  DefaultSymbolIdComposer,
  languageIngestIgnoreContribution,
  nativeLanguageCapabilities,
} from "../domains/language/index.js";

// trajectory/codegraph/symbols — the global symbol table
export { InMemoryGlobalSymbolTable } from "../domains/trajectory/codegraph/symbols/index.js";

// ingest/pipeline — pools, scanner, chunk-point builder, debug log, pool sizing
export {
  buildFileChunkPoints,
  buildPipelineConfig,
  ChunkerPool,
  createPipelinePhaseLog,
  defaultEnrichmentWorkerMemoryLimitMb,
  detectLanguage,
  FileScanner,
  initDebugLogger,
  pipelineLog,
  WorkerPoolEnrichmentExecutor,
} from "../domains/ingest/pipeline/index.js";

// ingest/infra + ingest/sync — the indexing lock, quarantine, skip record and snapshot stores
export { CollectionIndexingLock } from "../domains/ingest/infra/index.js";
export { QuarantineStore, ShardedSnapshotManager, SkippedFileStore } from "../domains/ingest/sync/index.js";

// explore — the working-tree overlay and its stores, readers and sweeps
export {
  createWorkingTreeBasePointStore,
  createWorkingTreeChunkLayer,
  createWorkingTreeChunkStore,
  createWorkingTreeDeltaReader,
  createWorkingTreeFileWriter,
  scheduleWorkingTreeBasePointSweep,
  scheduleWorkingTreeChunkSweep,
  WorkingTreeContentHashes,
  WorkingTreeDeltaWarmer,
  WorkingTreeDenseVectorSource,
  WorkingTreeOverlay,
  WorkingTreeTouchedBasePoints,
  WorkingTreeWatcher,
  WorkingTreeChangeClock,
} from "../domains/explore/index.js";

// trajectory — codegraph worker wiring, temporal commit buffer, static payload
export {
  CODEGRAPH_LANGUAGE_BY_EXTENSION,
  WorkingTreeGraphProcessBuilder,
  type CodegraphDeps,
  type CodegraphWorkerConfig,
  type TemporalCochangeConfig,
} from "../domains/trajectory/codegraph/index.js";
export { InMemoryTemporalSymbolCommitBuffer } from "../domains/trajectory/codegraph/temporal/index.js";
export { StaticPayloadBuilder } from "../domains/trajectory/static/index.js";

// Domain-owned code defaults bootstrap passes through raw and must still state (umixb)
export { resolveDomainEnvCodeDefaults } from "./internal/domain-env-code-defaults.js";

// maintenance — footprint, database migrations, worktree provisioning
export {
  classifyCollectionFootprints,
  CollectionFootprintFactory,
  CollectionFootprintPurger,
  type CodegraphDaemonLiveness,
  type FootprintFinding,
  type FootprintInventory,
} from "../domains/maintenance/footprint/index.js";
export {
  createDatabaseMigrationApplier,
  DATABASE_MIGRATIONS_MODULE_URL,
} from "../domains/maintenance/migration/database/index.js";
export { WorktreeProvisioner } from "../domains/maintenance/worktree/index.js";

// ── Project registry runtime (moved off the contract barrel, k7kmu C3) ──
// The env replay/seed/backend-resolution functions and the registry class are
// assembly-surface symbols: their consumers are cli commands and bootstrap,
// both of which import this barrel. The CONTRACT surface (`api/public`) keeps
// the types and the pure alias regex only (from `contracts/`).
export { CollectionRegistry, collectionHoldsCodegraphData } from "../domains/maintenance/registry/index.js";
export {
  REGISTRY_ENV_ALLOWLIST,
  REGISTRY_ENV_GROUPS,
  canonicalRegistryEnvKeys,
  registryEnvGroupMembers,
  editRegistryEnv,
  applyProjectConfigEnv,
  isEmbeddingBindingEnvKey,
  outerEnvForProjectStamp,
  outerEnvForRegistryEntry,
  overlayOnto,
  pickRegistryEntry,
  pickRegistryEnvSeed,
  replayableRegistryEnv,
  replayRegistryEnv,
  resolveChildCollectionEnv,
  projectConfigForEntry,
  resolveProjectEnv,
  withoutAmbientValues,
  RegistryQdrantBackendUnresolvedError,
  resolveRegistryQdrantBackend,
} from "../domains/maintenance/registry/index.js";
export type { CollectionEntry, ProjectEnvMode, ProjectInfo } from "../domains/maintenance/registry/index.js";
export type { RegistryLookup } from "../contracts/types/registry.js";

// ── Index freshness — auto-update watcher decision surface (hpg2; moved off
// the contract barrel by k7kmu C3 — a runtime domain edge) ──
export {
  AUTO_UPDATE_FAILURE_BACKOFF_MS,
  AUTO_UPDATE_RUN_TTL_MS,
  IndexFreshnessCheck,
} from "../domains/maintenance/freshness/index.js";
export type { IndexFreshnessVerdict } from "../domains/maintenance/freshness/index.js";

// The auto-update updater tells "the collection is already indexing" apart
// from a failed run (bd tea-rags-mcp-62pgi; moved off the contract barrel by
// k7kmu C3 — a runtime domain edge).
export { IndexingAlreadyInProgressError } from "../domains/ingest/errors/index.js";

// MCP tool registration surface — the facade bootstrap imports; deep imports
// of tools/ from outside api would be a facade bypass.
export { registerAllTools } from "./tools/index.js";
export { foldColumnTables } from "./tools/columns.js";
export { isAnswerBanner } from "./tools/answer-banner.js";
export type { HealthProbes } from "./tools/middleware/error-handler.js";
