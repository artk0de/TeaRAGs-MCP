/**
 * Composition root — assembles the full application graph from trajectories.
 *
 * Uses TrajectoryRegistry to aggregate payloadSignals, derivedSignals,
 * filters, and presets from all registered trajectories. The only place
 * that knows which trajectories exist.
 */

import type { GraphDbClientPool } from "../../adapters/duckdb/pool.js";
import type { EmbeddingProvider } from "../../adapters/embeddings/base.js";
import { readManifestFiles } from "../../adapters/filesystem/dependency-manifests.js";
import type {
  EmbeddingModelGuardPort,
  QdrantCollectionCatalog,
  QdrantCollectionLifecycle,
  QdrantPointWriter,
} from "../../adapters/qdrant/ports.js";
import {
  payloadFieldIndexSchema,
  SCHEMA_MANAGED_PAYLOAD_INDEX_KEYS,
  type PayloadFieldIndexSchema,
} from "../../adapters/qdrant/schema-manager.js";
import { processRustExternalSignatureSources } from "../../adapters/rust-signatures/index.js";
import { processRustcCallSiteSource } from "../../adapters/rustc-driver/callsite-source.js";
import {
  CODEGRAPH_SYMBOLS_PROVIDER_KEY,
  toPhysicalPayloadKey,
  type ChunkSetBumpScopes,
  type DerivedSignalDescriptor,
  type EnrichmentProvider,
  type FilterDescriptor,
  type FilterPresetDef,
  type IdentifierNamingConvention,
  type LanguageCodeVersions,
  type LanguageFactoryDescriptor,
  type PayloadSignalDescriptor,
  type PayloadSignalTreeRecompute,
  type RerankPreset,
  type SignalFloors,
  type StatsAccumulatorDescriptor,
  type TemporalSymbolCommitBuffer,
  type WorkerEnrichmentDescriptor,
} from "../../contracts/index.js";
import { OrderByFieldResolver, Reranker, resolvePresets, type RerankerPort } from "../../domains/explore/index.js";
import { validateSignalDependencies } from "../../domains/ingest/infra/index.js";
import {
  LanguageFactory,
  nativeLanguageCapabilities,
  renderLanguageCapabilityGuide,
  resolveChunkSetBumpScopes,
  resolveLanguageCapabilities,
  resolveLanguageCodeVersions,
} from "../../domains/language/index.js";
import type { DeclaredPayloadIndexSet } from "../../domains/maintenance/migration/payload_index_migrations/index.js";
import {
  CODEGRAPH_FILTER_PRESETS,
  createCodegraphTrajectories,
  type CodegraphDeps,
} from "../../domains/trajectory/codegraph/index.js";
import {
  CODEGRAPH_SYMBOLS_CHUNK_SIGNALS,
  CODEGRAPH_SYMBOLS_DERIVED_SIGNALS,
  CODEGRAPH_SYMBOLS_FILE_SIGNALS,
  codegraphFilters,
} from "../../domains/trajectory/codegraph/symbols/index.js";
import {
  GIT_FILTER_PRESETS,
  gitDerivedSignals,
  gitFilters,
  gitLineCountFormulas,
  gitPayloadSignalDescriptors,
  gitStatsAccumulators,
  type GitProviderConfig,
} from "../../domains/trajectory/git/index.js";
import {
  ALL_COMPOSITE_FILTER_PRESETS,
  buildCompositeFilterPresets,
  filterPayloadKeys,
  GitTrajectory,
  TrajectoryRegistry,
} from "../../domains/trajectory/index.js";
import {
  STATIC_FILTER_PRESETS,
  staticStatsAccumulators,
  StaticTrajectory,
} from "../../domains/trajectory/static/index.js";
import type {
  GetArchitecturePlannedEdgesResponse,
  GetArchitectureReportRequest,
  GetArchitectureReportToolResponse,
  GetArchitectureRestructurePlanResponse,
  GetArchitectureRestructureResponse,
} from "../public/dto/architecture.js";
import type { FindCoChangedRequest, FindCoChangedResult } from "../public/dto/cochange.js";
import type { GetOntologyReportRequest, GetOntologyReportResponse } from "../public/dto/ontology.js";
import type { ReviewChangesRequest, ReviewChangesResult } from "../public/dto/review.js";
import { buildCompositePresets } from "./composite-presets/index.js";
import { ArchitecturePlannedEdgeOps } from "./ops/architecture-planned-edge-ops.js";
import { ArchitectureReportOps } from "./ops/architecture-report-ops.js";
import { architectureReportViewOf, presentArchitectureReport } from "./ops/architecture-report/index.js";
import { ArchitectureRestructureOps } from "./ops/architecture-restructure-ops.js";
import { ArchitectureRestructurePlanOps } from "./ops/architecture-restructure-plan-ops.js";
import { CochangeOps } from "./ops/cochange-ops.js";
import { CollectionOps } from "./ops/collection-ops.js";
import { DocumentMetadataSchemaCompiler } from "./ops/document-metadata-schema.js";
import { DocumentOps } from "./ops/document-ops.js";
import { OntologyReportOps } from "./ops/ontology-report-ops.js";
import { ReviewChangesOps } from "./ops/review-changes-ops.js";

export interface CompositionResult {
  registry: TrajectoryRegistry;
  reranker: RerankerPort;
  allPayloadSignalDescriptors: PayloadSignalDescriptor[];
  allDerivedSignals: DerivedSignalDescriptor[];
  allStatsAccumulators: StatsAccumulatorDescriptor[];
  resolvedPresets: RerankPreset[];
  /**
   * Real `LanguageFactoryDescriptor` — all languages are native `domains/language/<lang>`
   * providers built by the factory itself (the legacy per-language adapter was
   * removed by tea-rags-mcp-jh40 once every vertical migrated). Injected into the
   * codegraph provider (walker + resolver capabilities). The chunker worker is a
   * SECOND composition root that builds its own factory (functions can't cross
   * the worker boundary).
   */
  languageFactory: LanguageFactoryDescriptor;
  /**
   * Per-language structural-signal floors, resolved once from the language
   * factory. Handed to every consumer that turns percentiles into labels —
   * the reranker's overlay and `IndexMetricsQuery`'s labelMap — so neither has
   * to reach into `domains/language` itself.
   */
  signalFloors: Map<string, SignalFloors>;
  /**
   * Per-language code versions of THIS build (bd tea-rags-mcp-frwka) — the
   * grammar each language parses with plus its hand-bumped chunking / walker /
   * codegraph-schema revisions. Resolved once here for the same reason
   * `signalFloors` is: the composition root is the only layer allowed to bridge
   * `domains/language`, and both consumers sit outside it — the ingest path
   * stamps it onto the registry entry, the maintenance monitor compares it.
   */
  languageCodeVersions: Map<string, LanguageCodeVersions>;
  /**
   * Declared scope of each chunk-set bump, per language plus `*`
   * (bd tea-rags-mcp-j4oww). The drift monitor renders the minimal scoped
   * `--force` from it; the indexing run decides from the SAME map which stamps a
   * scoped force may advance.
   */
  languageChunkSetBumpScopes: Map<string, ChunkSetBumpScopes>;
  /**
   * `LanguageCapability.naming` per language that declares one (bd
   * tea-rags-mcp-4p3sb.12) — the casing per identifier role and the
   * non-concept types the naming lexicon reads. Resolved here for the same
   * reason as `signalFloors`: the lexicon's ops must not reach into
   * `domains/language`.
   */
  namingConventions: Map<string, IdentifierNamingConvention>;
}

export interface CompositionOptions {
  /**
   * Git trajectory provider configuration. The GitEnrichmentProvider is
   * constructed inside GitTrajectory at composition time so the registry's
   * `getAllEnrichmentProviders()` returns a fully-configured provider —
   * IngestFacade consumes the registry list directly (no inline
   * construction). When omitted, GitTrajectory wires with default config.
   */
  git?: {
    config?: Partial<GitProviderConfig>;
    /**
     * Worker-pool descriptor built by the bootstrap composition root (which
     * alone knows the absolute compiled-JS worker module path). When present,
     * the GitEnrichmentProvider surfaces it so `WorkerPoolEnrichmentExecutor`
     * dispatches git blame off-thread instead of inline. Omitted in tests ⇒
     * inline-only (graceful fallback). bd tea-rags-mcp-dz7f.
     */
    workerDescriptor?: WorkerEnrichmentDescriptor;
    /**
     * Run-scoped main-thread buffer absorbing per-symbol commit sets during
     * the chunk walk (bd tea-rags-mcp-3gz4f). The composition root must pass
     * the SAME instance here and to `codegraph.temporalSymbolCommits` — the
     * git provider fills it, the temporal completion hook drains it.
     */
    temporalSymbolCommits?: TemporalSymbolCommitBuffer;
  };
  /**
   * When provided, registers the codegraph L1 family (Slice 1: Symbols).
   * Bootstrap supplies these deps when `CODEGRAPH_ENABLED` is true; tests
   * pass them directly. Omitting opts the family out — the rest of the
   * composition is unaffected.
   */
  codegraph?: CodegraphDeps;
}

/**
 * Assemble the gated filter-preset catalog for a composition.
 *
 * Static presets are always-on. Git presets gate on the "git" key;
 * codegraph presets gate on "codegraph.symbols". Composite presets gate
 * via `buildCompositeFilterPresets`, which drops any preset whose
 * `requires` references a non-registered trajectory key. Mirrors the
 * rerank-preset gating done by `buildCompositePresets`.
 */
export function assembleFilterPresets(registeredKeys: ReadonlySet<string>): FilterPresetDef[] {
  return [
    ...STATIC_FILTER_PRESETS,
    ...(registeredKeys.has("git") ? GIT_FILTER_PRESETS : []),
    ...(registeredKeys.has(CODEGRAPH_SYMBOLS_PROVIDER_KEY) ? CODEGRAPH_FILTER_PRESETS : []),
    ...buildCompositeFilterPresets(registeredKeys),
  ];
}

/**
 * Every payload signal descriptor any trajectory of THIS BUILD declares — the
 * full registry, regardless of which trajectories this process registers.
 *
 * `createComposition` registers codegraph only when its deps are supplied
 * (`CODEGRAPH_ENABLED`), so `allPayloadSignalDescriptors` answers "what this
 * process reads", not "what the index may carry". Judging a stored payload
 * index by the former would make a codegraph-off run treat codegraph's keys as
 * orphans; schema-v16 judges by this instead (bd tea-rags-mcp-q34ic).
 *
 * A trajectory added to `createComposition` must be added here too —
 * `tests/core/api/composition-full-registry-payload-signals.test.ts` fails
 * until it is.
 */
export function fullRegistryPayloadSignalDescriptors(): PayloadSignalDescriptor[] {
  return [
    ...new StaticTrajectory().payloadSignals,
    ...gitPayloadSignalDescriptors,
    ...CODEGRAPH_SYMBOLS_FILE_SIGNALS,
    ...CODEGRAPH_SYMBOLS_CHUNK_SIGNALS,
  ];
}

/**
 * Every payload signal's tree dependence and every `line-count` formula of
 * THIS BUILD (bd tea-rags-mcp-39xca.20) — what the working-tree overlay applies
 * to a delta row. Full registry for the reason above: a delta row inherits
 * whatever its base INDEX carries, whichever trajectories this process
 * registers. Only git declares `line-count` signals.
 *
 * `tests/core/api/internal/payload-signal-tree-dependence.test.ts` fails when
 * this disagrees with a composition registering every trajectory.
 */
export function fullRegistryPayloadSignalTreeRecompute(): PayloadSignalTreeRecompute {
  return { descriptors: fullRegistryPayloadSignalDescriptors(), lineCountFormulas: gitLineCountFormulas };
}

/**
 * Every stats accumulator any trajectory of THIS BUILD declares — the companion
 * of `fullRegistryPayloadSignalDescriptors`, for the same reason.
 *
 * Accumulators are what fill `distributions`: language and chunk-type counts,
 * the distinct-path set behind `totalFiles`, author tallies, the git time
 * range. Recomputing stats without them does not fail — it silently yields a
 * stats file whose `perLanguage` map is EMPTY, because the per-language share
 * gate divides by a language count that nothing produced.
 *
 * A trajectory added to `createComposition` must be added here too —
 * `tests/core/api/composition-full-registry-stats-accumulators.test.ts` fails
 * until it is.
 */
/**
 * Every derived signal any trajectory of THIS BUILD declares — the companion
 * of `fullRegistryPayloadSignalDescriptors`, for the same reason: the payload
 * indexes rank_chunks orders by must not depend on the flags of the process
 * that decides them.
 *
 * A trajectory added to `createComposition` must be added here too —
 * `tests/core/api/composition-declared-payload-indexes.test.ts` fails until it is.
 */
export function fullRegistryDerivedSignals(): DerivedSignalDescriptor[] {
  return [...new StaticTrajectory().derivedSignals, ...gitDerivedSignals, ...CODEGRAPH_SYMBOLS_DERIVED_SIGNALS];
}

/**
 * The payload index set this build declares (bd tea-rags-mcp-mimq0), consumed by
 * the `payloadIndexes` reconcile on every reindex sweep and by `initializeSchema`
 * for a new collection.
 *
 * REQUIRED = the schema pipeline's own indexes ∪ every physical path rank_chunks
 * can order by, resolved by the rule a query uses (`OrderByFieldResolver`) over
 * the full registry, ∪ every physical key a typed filter or a filter preset can
 * condition on (bd tea-rags-mcp-18xh5), learned by running those builders
 * (`filterPayloadKeys`) — each with the schema `payloadFieldIndexSchema` gives
 * it, the same schema `ScrollRankStrategy` creates lazily. A filter key no
 * payload signal descriptor names (`git.file.recentDominantAuthorEmail`, the
 * email arm of `recentAuthor`) takes the type of the value its condition
 * matches; a range over such a key has no safe schema and is left out. KNOWN =
 * the physical key of every full-registry payload signal: an index there is
 * legitimate even when nothing requires it (the set schema-v16 judged against).
 */
export function declaredPayloadIndexSet(): DeclaredPayloadIndexSet {
  const signals = fullRegistryPayloadSignalDescriptors();
  const types = new Map(signals.map((descriptor) => [toPhysicalPayloadKey(descriptor.key), descriptor.type] as const));

  const required = new Map<string, PayloadFieldIndexSchema>();
  const declare = (path: string, type: PayloadSignalDescriptor["type"] | undefined): void => {
    const schema = type === undefined ? undefined : payloadFieldIndexSchema(path, type);
    if (schema && !required.has(path)) required.set(path, schema);
  };
  for (const key of SCHEMA_MANAGED_PAYLOAD_INDEX_KEYS) {
    // A managed key's schema never depends on the declared type.
    declare(key, "number");
  }
  for (const path of new OrderByFieldResolver(fullRegistryDerivedSignals(), signals).allOrderByPaths()) {
    declare(path, types.get(path));
  }
  for (const [path, matchedType] of filterPayloadKeys(fullRegistryFilters(), fullRegistryFilterPresets())) {
    declare(path, types.get(path) ?? matchedType);
  }

  return { required, known: new Set(types.keys()) };
}

/**
 * Every typed filter any trajectory of THIS BUILD declares — the companion of
 * `fullRegistryPayloadSignalDescriptors`: the filter keys a collection needs
 * indexed must not depend on the flags of the process that decides them.
 *
 * A trajectory added to `createComposition` must be added here too —
 * `tests/core/api/composition-declared-payload-indexes.test.ts` fails until it is.
 */
export function fullRegistryFilters(): FilterDescriptor[] {
  return [...new StaticTrajectory().filters, ...gitFilters, ...codegraphFilters];
}

/**
 * Every filter preset of THIS BUILD, ungated — `assembleFilterPresets` with
 * every trajectory registered. Same reason and same parity test as
 * `fullRegistryFilters`.
 */
export function fullRegistryFilterPresets(): FilterPresetDef[] {
  return [
    ...STATIC_FILTER_PRESETS,
    ...GIT_FILTER_PRESETS,
    ...CODEGRAPH_FILTER_PRESETS,
    ...ALL_COMPOSITE_FILTER_PRESETS,
  ];
}

export function fullRegistryStatsAccumulators(): StatsAccumulatorDescriptor[] {
  return [...staticStatsAccumulators, ...gitStatsAccumulators];
}

export async function createComposition(options: CompositionOptions = {}): Promise<CompositionResult> {
  // Real LanguageFactoryDescriptor: it ENCAPSULATES construction. All languages are
  // native `domains/language/<lang>` providers built by the factory itself; each
  // native provider carries its own resolver, built with the configured
  // ambiguous-resolve mode (threaded via CodegraphDeps). Built before the
  // codegraph trajectory so it can be injected into the codegraph provider.
  const languageFactory = new LanguageFactory({
    ambiguousResolveMode: options.codegraph?.ambiguousResolveMode,
    manifestFilesReader: readManifestFiles,
    rustExternalSignatureSources: processRustExternalSignatureSources(),
    ...(options.codegraph?.rustDriver?.enabled
      ? { rustcCallSiteSource: processRustcCallSiteSource(options.codegraph.rustDriver) }
      : {}),
  });
  // bd tea-rags-mcp-zkd96 — the factory reaches per-language verticals through
  // a lazy module registry, and the codegraph trajectory's provider eagerly
  // constructs providers for every supported language at registration. The
  // composition root is the seam that makes every language loadable: preload
  // the full set before any trajectory sees the factory.
  await languageFactory.preload();

  const registry = new TrajectoryRegistry();
  registry.register(new StaticTrajectory());
  registry.register(
    new GitTrajectory(options.git?.config, options.git?.workerDescriptor, options.git?.temporalSymbolCommits),
  );
  if (options.codegraph) {
    for (const trajectory of createCodegraphTrajectories({ ...options.codegraph, languageFactory })) {
      registry.register(trajectory);
    }
  }

  // Assemble + gate the filter-preset catalog by registered trajectory
  // keys, then load it into the registry (pure data owner). Done before
  // Reranker construction and before validateSignalDependencies so the
  // validation sees the REAL filter presets alongside the real descriptors.
  const filterPresets = assembleFilterPresets(new Set(registry.getRegisteredKeys()));
  registry.setFilterPresets(filterPresets);

  const allPayloadSignalDescriptors = registry.getAllPayloadSignalDescriptors();
  // Fail-loud at composition time: if any descriptor's confidence block
  // references a percentile that the support signal doesn't declare
  // (neither stats.labels nor stats.percentilesToCompute), this throws.
  // The filter presets are validated too — a filter preset referencing a
  // pN that the descriptor doesn't declare throws here. Prevents silent
  // fallback in production. See `validateSignalDependencies` for details.
  validateSignalDependencies(allPayloadSignalDescriptors, filterPresets);
  const allDerivedSignals = registry.getAllDerivedSignals();
  const allStatsAccumulators = registry.getAllStatsAccumulators();
  // Trajectory presets come from the registry (one trajectory per preset);
  // composite presets cross trajectories (e.g. blastRadius weights
  // codegraph.fanIn + git.churn) and live in their own namespace under
  // `internal/composite-presets/` (absorbed into api, bd tea-rags-mcp-54xwd.4).
  // The resolver merges by
  // (name, tools[i]) and the composite list wins, so composites override
  // trajectory presets of the same name without modifying them in place.
  // Gating: buildCompositePresets filters each composite against the
  // registered trajectory keys — a composite whose `requires` references
  // a non-registered trajectory is silently dropped.
  const compositePresets = buildCompositePresets(new Set(registry.getRegisteredKeys()));
  const resolvedPresets = resolvePresets(registry.getAllPresets(), compositePresets);
  // Per-language structural floors. The composition root is the only layer
  // allowed to bridge `domains/language` into `domains/explore` — the explore
  // domain receives the resolved map, exactly as it receives descriptors and
  // presets, and never imports the language domain itself.
  const signalFloors = languageFactory.signalFloors();
  const reranker = new Reranker(allDerivedSignals, resolvedPresets, allPayloadSignalDescriptors, signalFloors);
  // Passthrough the registered filter-preset names so the MCP schema layer
  // (SchemaBuilder) can surface them through its single Reranker dependency.
  reranker.setFilterPresetNames(registry.filterPresetNames());
  // Same passthrough for the typed filter params the registry applies — the
  // schema layer exposes only these, so a trajectory that is not registered
  // (codegraph off) contributes no dead params (bd tea-rags-mcp-86wsz).
  reranker.setFilterParamNames(registry.getAllFilters().map((f) => f.param));

  return {
    registry,
    reranker,
    allPayloadSignalDescriptors,
    allDerivedSignals,
    allStatsAccumulators,
    resolvedPresets,
    languageFactory,
    signalFloors,
    languageCodeVersions: resolveLanguageCodeVersions(languageFactory.capabilities()),
    languageChunkSetBumpScopes: resolveChunkSetBumpScopes(languageFactory.capabilities()),
    namingConventions: new Map(
      [...languageFactory.capabilities()].flatMap(([language, capability]) =>
        capability.naming ? [[language, capability.naming] as const] : [],
      ),
    ),
  };
}

/**
 * `EnrichmentProvider.algorithmVersion` per provider key, for the providers a
 * slice actually enriches with (bd tea-rags-mcp-xi2r9). One derivation for both
 * consumers: the ingest slice stamps it, the trajectory-version drift monitor
 * compares against it — two derivations could disagree on which providers count.
 */
export function enrichmentAlgorithmVersions(providers: readonly EnrichmentProvider[]): Map<string, number> {
  const versions = new Map<string, number>();
  for (const provider of providers) {
    if (provider.algorithmVersion !== undefined) versions.set(provider.key, provider.algorithmVersion);
  }
  return versions;
}

// ---------------------------------------------------------------------------
// App-layer ops composition (bd tea-rags-mcp-0qaht.12)
// ---------------------------------------------------------------------------

/**
 * Infrastructure handles the App-layer ops wrap. A structural subset of
 * `AppDeps`: `createApp` hands its whole deps object here on the fallback
 * path, and bootstrap passes the same handles explicitly on the DI path.
 */
export interface AppOpsDeps {
  qdrant: QdrantCollectionCatalog & QdrantCollectionLifecycle & QdrantPointWriter;
  embeddings: EmbeddingProvider;
  quantizationScalar: boolean;
  turboQuant: boolean;
  modelGuard?: EmbeddingModelGuardPort;
  /**
   * Per-collection DuckDB pool — present when codegraph is wired. CollectionOps
   * uses it to delete the per-collection DuckDB file when the Qdrant collection
   * is dropped; omitted → Qdrant-only cleanup.
   */
  codegraphPool?: GraphDbClientPool;
}

/** The App-layer ops pair `createApp` delegates collection/document endpoints to. */
export interface AppOpsComposition {
  collection: CollectionOps;
  document: DocumentOps;
}

/**
 * Compose the App-layer ops (CollectionOps + DocumentOps) over ONE shared
 * `DocumentMetadataSchemaCompiler` — the schema `create_collection` compiles
 * is the validator `add_documents` then finds cached. Construction lives in
 * the composition root so `public/app.ts` receives ready handlers via DI
 * instead of importing ops modules: bootstrap calls this explicitly, and
 * `createApp` falls back to it for callers that hand raw `AppDeps` handles
 * only (the bare-AppDeps test path).
 */
export function composeAppOps(deps: AppOpsDeps): AppOpsComposition {
  const metadataSchemas = new DocumentMetadataSchemaCompiler();
  return {
    collection: new CollectionOps(
      deps.qdrant,
      deps.embeddings,
      deps.quantizationScalar,
      deps.turboQuant,
      deps.modelGuard,
      deps.codegraphPool,
      metadataSchemas,
    ),
    document: new DocumentOps(deps.qdrant, deps.embeddings, deps.modelGuard, metadataSchemas),
  };
}

/**
 * The architecture report for a collection with no codegraph database:
 * nothing read, `edgeCount: 0` telling it apart from a judged clean graph —
 * `ArchitectureReportOps.empty`, surfaced by the composition root so the
 * App's codegraph-off fallback needs no deep ops import. In the tool view
 * (bd tea-rags-mcp-9ah49), like the facade's answer.
 */
export function emptyArchitectureReport(request: GetArchitectureReportRequest): GetArchitectureReportToolResponse {
  const report = ArchitectureReportOps.empty(request);
  return presentArchitectureReport(report, architectureReportViewOf(request), report.workingTree);
}

/**
 * The planned-edge verdicts for a collection with no codegraph database:
 * every edge UNJUDGED `noCodegraph` — `ArchitecturePlannedEdgeOps.unavailable`,
 * surfaced for the same reason as `emptyArchitectureReport`.
 */
export function unjudgedPlannedArchitectureEdges(
  request: GetArchitectureReportRequest,
): GetArchitecturePlannedEdgesResponse {
  return ArchitecturePlannedEdgeOps.unavailable(request);
}

/**
 * The restructure answer for a collection with no codegraph database:
 * nothing simulated — `ArchitectureRestructureOps.unavailable`, surfaced for
 * the same reason as `emptyArchitectureReport`.
 */
export function unsimulatedArchitectureRestructure(
  request: GetArchitectureReportRequest,
): GetArchitectureRestructureResponse {
  return ArchitectureRestructureOps.unavailable(request);
}

/**
 * The restructurePlan answer for a collection with no codegraph database:
 * nothing planned — `ArchitectureRestructurePlanOps.unavailable`, surfaced for
 * the same reason as `emptyArchitectureReport`.
 */
export function unplannedArchitectureRestructure(
  request: GetArchitectureReportRequest,
): GetArchitectureRestructurePlanResponse {
  return ArchitectureRestructurePlanOps.unavailable(request);
}

/**
 * The ontology report for a collection with no readable codegraph: nothing
 * read, requested sections empty — `OntologyReportOps.empty`, surfaced by
 * the composition root for the same reason as `emptyArchitectureReport`.
 */
export function emptyOntologyReport(request: GetOntologyReportRequest): GetOntologyReportResponse {
  return OntologyReportOps.empty(request);
}

/**
 * The co-change answer for a collection with no codegraph database: `built
 * false`, every requested file listed with no partners — honest empty, never
 * "no partners". `CochangeOps.empty`, surfaced by the composition root for
 * the same reason as `emptyArchitectureReport`.
 */
export function emptyCochangeResult(request: FindCoChangedRequest): FindCoChangedResult {
  return CochangeOps.empty(request.files);
}

/**
 * The review answer of an App built without a review facade: every requested
 * section not built, envelope zeroed — `ReviewChangesOps.empty`, surfaced by
 * the composition root for the same reason as `emptyArchitectureReport`.
 */
export function emptyReviewChangesResult(request: ReviewChangesRequest): ReviewChangesResult {
  return ReviewChangesOps.empty(request);
}

/**
 * Per-language capability resolution (bd tea-rags-mcp-89k7k.9) — the domain
 * implementation surfaced for `App.resolveLanguageCapabilities`, so
 * `public/app.ts` receives the handler through the composition root instead of
 * importing the domain module: the api/public VALUE edge into
 * `domains/language/capability` dies here, at the main-sequence-ideal place
 * for the unstable dependency. Reached through the domain facade
 * (`domains/language/index.js`), never the deep module. The build-lease half
 * of the same bead rides `ProjectRegistryOps#isCollectionBuildInFlight`,
 * which already owned that domain edge.
 */
export { resolveLanguageCapabilities };

/**
 * Language-capability guide over the native descriptors — surfaced for
 * `App.renderLanguageCapabilityGuide` on the same terms as the resolver above.
 */
export function languageCapabilityGuide(): string {
  return renderLanguageCapabilityGuide(nativeLanguageCapabilities());
}
