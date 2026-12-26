/**
 * App — unified public API contract for tea-rags.
 *
 * The CONTRACT layer, nothing else (bd tea-rags-mcp-89k7k.22): this file holds
 * the `App` interface (what MCP/CLI consumers depend on) — type-only. The
 * factory that wires deps into an App, and `AppDeps` (what bootstrap provides
 * to create one, k7kmu C1), live in the composition root,
 * `api/internal/app-factory.ts`, re-exported through the api root barrel;
 * a runtime edge from this stable layer into the unstable assembly would put
 * the whole consumer surface in a dependency cycle with it.
 *
 * To add a new endpoint:
 * 1. Add DTO to public/dto/<domain>.ts
 * 2. Add method to the App interface below
 * 3. Implement in internal/facades/ or internal/ops/
 * 4. Wire via internal/composition.ts (ops construction) + createApp() in
 *    internal/app-factory.ts
 * 5. Register MCP tool in src/core/api/tools/
 */

import type { CollectionPointReader } from "../../contracts/types/collection-point-reader.js";
import type { LanguageCapability } from "../../contracts/types/language.js";
import type {
  CollectionEntry,
  PathCollectionResolver,
  ProjectInfo,
  RegistryLookup,
} from "../../contracts/types/registry.js";
import type {
  AcknowledgeDocSectionsRequest,
  AcknowledgeDocSectionsResult,
  AddDocumentsRequest,
  CollectionInfo,
  CollectionMemoryMetrics,
  CreateCollectionRequest,
  DeleteDocumentsRequest,
  DocDriftReport,
  EnrichmentProgressCallback,
  ExploreCodeRequest,
  ExploreResponse,
  FindCoChangedRequest,
  FindCoChangedResult,
  FindCyclesRequest,
  FindCyclesResponse,
  FindRecipeRequest,
  FindRecipeResult,
  FindSimilarRequest,
  FindSymbolRequest,
  GetArchitecturePlannedEdgesResponse,
  GetArchitectureReportRequest,
  GetArchitectureReportToolResponse,
  GetArchitectureRestructurePlanResponse,
  GetArchitectureRestructureResponse,
  GetCalleesRequest,
  GetCalleesResponse,
  GetCallersRequest,
  GetCallersResponse,
  GetOntologyReportRequest,
  GetOntologyReportResponse,
  HybridSearchRequest,
  IndexMetrics,
  IndexMetricsReadOptions,
  IndexOptions,
  IndexStats,
  IndexStatus,
  ListProjectsRequest,
  ListProjectsResponse,
  NamingLexiconRequest,
  NamingLexiconResult,
  PathTraceResult,
  PresetDescriptors,
  ProgressCallback,
  ProjectGroupRegistration,
  ProjectGroupRegistrationRequest,
  ProjectGroupRemoval,
  ProjectRegistryAddress,
  RankChunksRequest,
  ReviewChangesRequest,
  ReviewChangesResult,
  ReviewDocsRequest,
  ReviewSectionId,
  SemanticSearchRequest,
  TracePathRequest,
} from "./dto/index.js";

// ---------------------------------------------------------------------------
// App interface
// ---------------------------------------------------------------------------

export interface App {
  // -- Search (→ internal/facades/explore-facade.ts) --
  semanticSearch: (request: SemanticSearchRequest) => Promise<ExploreResponse>;
  hybridSearch: (request: HybridSearchRequest) => Promise<ExploreResponse>;
  rankChunks: (request: RankChunksRequest) => Promise<ExploreResponse>;
  searchCode: (request: ExploreCodeRequest) => Promise<ExploreResponse>;
  findSimilar: (request: FindSimilarRequest) => Promise<ExploreResponse>;
  findSymbol: (request: FindSymbolRequest) => Promise<ExploreResponse>;
  /** The project's rule for a task (bd tea-rags-mcp-hyp8y.1.8, → internal/ops/recipe-ops). */
  findRecipe: (request: FindRecipeRequest) => Promise<FindRecipeResult>;

  // -- Indexing (→ internal/facades/ingest-facade.ts) --
  indexCodebase: (
    path: string,
    options?: IndexOptions,
    progress?: ProgressCallback,
    enrichmentProgress?: EnrichmentProgressCallback,
  ) => Promise<IndexStats>;
  /**
   * Resolve once the current run's background enrichment has settled. The CLI
   * worker awaits this so its short-lived process outlives enrichment; the MCP
   * server (long-lived) never needs it.
   */
  whenEnrichmentComplete: () => Promise<void>;
  /** `options.collection` scopes the sub-collection block to those collections (`main` = the parent row). */
  getIndexStatus: (path: string, options?: { collection?: string | string[] }) => Promise<IndexStatus>;
  clearIndex: (path: string) => Promise<void>;

  // -- Collections (→ internal/ops/collection-ops.ts) --
  createCollection: (request: CreateCollectionRequest) => Promise<CollectionInfo>;
  listCollections: () => Promise<string[]>;
  getCollectionInfo: (name: string) => Promise<CollectionInfo>;
  /**
   * The server's memory/storage report for a collection or alias — disk, RAM
   * and page-cache bytes per component. Null when the server cannot report it
   * (Qdrant without the endpoint, missing collection, unreachable); never throws.
   */
  getCollectionMemory: (name: string) => Promise<CollectionMemoryMetrics | null>;
  deleteCollection: (name: string) => Promise<void>;

  // -- Documents (→ internal/ops/document-ops.ts) --
  addDocuments: (request: AddDocumentsRequest) => Promise<{ count: number }>;
  deleteDocuments: (request: DeleteDocumentsRequest) => Promise<{ count: number }>;

  // -- Index metrics (→ internal/facades/explore-facade.ts) --
  getIndexMetrics: (path: string, options?: IndexMetricsReadOptions) => Promise<IndexMetrics>;

  // -- Schema descriptors (→ Reranker via deps) --
  getSchemaDescriptors: () => PresetDescriptors;

  /**
   * Every drift axis the build can see, folded into ONE rendered report with
   * ONE `Run:` line (→ `IndexDriftReporter` via deps). Payload keys and
   * per-language code versions are disjoint conditions but share a remedy
   * lattice, so a reader who acts on the report repairs both in a single run
   * rather than reindexing twice. Null when nothing moved.
   *
   * `consume` has no default, on purpose: forgetting it would silently spend a
   * warning that belongs to someone else, so every caller states which it is.
   *
   * Nothing reaching this method consumes today. Drift is reported only where
   * a reader asks about the index — `get_index_status`, `index_codebase` and
   * the prime digest; search / find_symbol / graph / review answers carry none
   * (bd tea-rags-mcp-68jud: a benchmark saw it on 43/43 read answers, acted on
   * 0). Both callers here pass `consume: false`: asking twice must report
   * twice. `consume` decides it on BOTH branches: a collection-addressed
   * request is no more an inspection than a path-addressed one.
   */
  checkIndexDrift: (req: { path?: string; collection?: string; consume: boolean }) => Promise<string | null>;

  // -- Project registry (→ internal/ops/project-registry-ops.ts) --
  registerProject: (input: {
    path: string;
    name: string;
  }) => Promise<{ collectionName: string; alreadyIndexed: boolean }>;
  listProjects: () => Promise<{ projects: ProjectInfo[] }>;
  /** The MCP `list_projects` answer: compact rows, or one project's full record (→ ProjectRegistryOps#listing). */
  getProjectListing: (request: ListProjectsRequest) => Promise<ListProjectsResponse>;
  unregisterProject: (input: ProjectRegistryAddress) => Promise<{ removed: boolean }>;
  /** Create or overwrite a project group (→ ProjectRegistryOps#registerGroup). */
  registerGroup: (input: ProjectGroupRegistrationRequest) => Promise<ProjectGroupRegistration>;
  unregisterGroup: (input: { name: string }) => Promise<ProjectGroupRemoval>;

  // -- Codegraph (→ internal/facades/graph-facade.ts) --
  getCallers: (request: GetCallersRequest) => Promise<GetCallersResponse>;
  getCallees: (request: GetCalleesRequest) => Promise<GetCalleesResponse>;
  findCycles: (request: FindCyclesRequest) => Promise<FindCyclesResponse>;
  /** Architecture diagnostics (bd tea-rags-mcp-94hd9) — Stable Dependencies violations, root causes, exclusions. */
  getArchitectureReport: (request: GetArchitectureReportRequest) => Promise<GetArchitectureReportToolResponse>;
  /** `get_architecture_report` planned-edges mode (bd tea-rags-mcp-xb669.2) — write-time dependency-norm verdicts. */
  judgePlannedArchitectureEdges: (
    request: GetArchitectureReportRequest,
  ) => Promise<GetArchitecturePlannedEdgesResponse>;
  /** `get_architecture_report` restructure mode (bd tea-rags-mcp-r8hme.21) — violation delta of a what-if move / merge / split. */
  simulateArchitectureRestructure: (
    request: GetArchitectureReportRequest,
  ) => Promise<GetArchitectureRestructureResponse>;
  /** `get_architecture_report` restructurePlan mode (bd tea-rags-mcp-cm9gt.2) — greedy ordered plan over candidate hypotheses. */
  planArchitectureRestructure: (
    request: GetArchitectureReportRequest,
  ) => Promise<GetArchitectureRestructurePlanResponse>;
  tracePath: (request: TracePathRequest) => Promise<PathTraceResult>;
  /** Naming lexicon (bd tea-rags-mcp-4p3sb.12) — the project's names per type / callee / concept, verdicts on drafts. */
  getNamingLexicon: (request: NamingLexiconRequest) => Promise<NamingLexiconResult>;
  /** Naming ontology audit (bd tea-rags-mcp-4p3sb.20) — synonyms, homonyms, outliers, symbol collisions. */
  getOntologyReport: (request: GetOntologyReportRequest) => Promise<GetOntologyReportResponse>;
  /** Doc drift audit (bd tea-rags-mcp-ltqx3) — dirty sections, stored broken refs, unlinked docs (→ internal/ops/doc-drift-ops). */
  reviewDocs: (request: ReviewDocsRequest) => Promise<DocDriftReport>;
  /** Re-stamp named doc sections with their targets' current hashes; an unknown section refuses the call. */
  acknowledgeDocSections: (request: AcknowledgeDocSectionsRequest) => Promise<AcknowledgeDocSectionsResult>;
  /** Co-change partners (bd tea-rags-mcp-l1ot.1) — the temporal sub-graph: which files historically changed together. */
  findCoChanged: (request: FindCoChangedRequest) => Promise<FindCoChangedResult>;
  /**
   * Diff-scoped review (bd tea-rags-mcp-89k7k.1.4) — every report over ONE
   * working-tree change in one call, as sections keyed by id (naming,
   * incompleteChange, cohesion; architecture when its provider ships).
   */
  reviewChanges: (request: ReviewChangesRequest) => Promise<ReviewChangesResult>;
  /**
   * The registered review-section ids — the live section-provider registry (bd
   * tea-rags-mcp-89k7k.1.4), vended through the App (Uniform Access, bd
   * tea-rags-mcp-89k7k.22) so the MCP `sections` enum derives from the same
   * registry the orchestration reads, without a runtime edge from this
   * contract layer into the ops that derive it.
   */
  reviewSectionIds: () => readonly [ReviewSectionId, ...ReviewSectionId[]];

  // -- Domain runtime queries (Uniform Access, bd tea-rags-mcp-89k7k.9) --
  // The barrel no longer VALUE-re-exports these from their domains: the App
  // interface is the consumer surface, the implementations stay in their
  // domains, and the unstable edges live in the composition root / ops where
  // they belong on the main sequence.
  /**
   * Per-language capability descriptors — the native descriptor where
   * `domains/language` ships one, the unsupported-fallback descriptor
   * otherwise. Static ceilings, never measured numbers: `prime` pairs them
   * with the realized resolve rate it already reads (bd tea-rags-mcp-xip6g).
   */
  resolveLanguageCapabilities: (languages: readonly string[]) => Map<string, LanguageCapability>;
  /**
   * Agent-facing language-capability guide (matrix, scales, realized-trust
   * note) rendered from the native descriptors — the generated rule minus its
   * `## For humans` tail. Backs `tea-rags://guide/language-capability`.
   */
  renderLanguageCapabilityGuide: () => string;
  /**
   * Whether a collection's build lease is live — the same predicate the orphan
   * report, the version cleanup and registry recovery honour (bd
   * tea-rags-mcp-9ovlp). The marker reader is caller-supplied: read-only CLI
   * paths hold their own Qdrant client rather than the App's.
   */
  isCollectionBuildInFlight: (
    qdrant: CollectionPointReader,
    collection: string,
    options?: { deadWriterEvidenceUpTo?: number },
  ) => Promise<boolean>;
  /**
   * The registry entry whose index a read addressed by `path` alone is served
   * from — the rule the server resolves a request path by
   * (`resolveWorkingTree`): a linked worktree nobody registered reads its
   * repository's entry. Null when no entry claims the index. The registry is
   * caller-supplied, like the lease predicate's marker reader: the read-only
   * CLI paths hold their own (bd tea-rags-mcp-nkstp).
   *
   * @throws the path-validation errors for a bad `path`.
   */
  resolveBaseIndexEntry: (registry: RegistryLookup, path: string) => CollectionEntry | null;
  /**
   * The shared path→collection resolver (`createPathCollectionResolver`): the
   * entry that claims the path wins, the deterministic path hash — pinned to
   * the canonical spelling — is only its fallback (bd tea-rags-mcp-dxa9w).
   * Registry caller-supplied, same as {@link App.resolveBaseIndexEntry}.
   */
  createPathCollectionResolver: (registry: RegistryLookup) => PathCollectionResolver;

  // -- Provider availability — sync query used by MCP tool registrars to
  // skip registration when a required trajectory provider is not loaded.
  // Source of truth is the registered trajectory keys at composition time.
  hasProvider: (key: string) => boolean;
}
