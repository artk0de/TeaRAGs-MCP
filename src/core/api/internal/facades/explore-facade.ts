/**
 * ExploreFacade — public delegation surface for explore/search operations.
 *
 * The facade does two things: (1) synchronous input validation, and
 * (2) delegation to ExploreOps. All pipeline work — resolve, guard,
 * ensureStats, embed, filter merge, strategy execution, drift warning —
 * lives in ExploreOps. Re-export of CollectionNotFoundError preserves
 * the existing public error name.
 */

import type { EmbeddingProvider } from "../../../adapters/embeddings/base.js";
import type { StatsCache } from "../../../adapters/filesystem/stats-cache.js";
import type { QdrantManager } from "../../../adapters/qdrant/client.js";
import type { EmbeddingModelGuardPort } from "../../../adapters/qdrant/ports.js";
import type {
  ContainerAncestorResolver,
  SymbolChunkResolver,
  SymbolVisibilityResolver,
} from "../../../contracts/types/codegraph.js";
import { CONTAINS_MAX_LIMIT } from "../../../contracts/types/contains-match.js";
import {
  CONTAINS_MAX_LITERALS,
  CONTAINS_MIN_LITERAL_LENGTH,
  type LiteralMatcher,
} from "../../../contracts/types/literal-match.js";
import type { ProjectGroupLookup, RegistryLookup } from "../../../contracts/types/registry.js";
import type { PayloadSignalDescriptor, SignalFloors } from "../../../contracts/types/trajectory.js";
import {
  CollectionNotFoundError as DomainCollectionNotFoundError,
  InvalidQueryError,
  type ExploreRequestScope,
  type RerankerPort,
  type WorkingTreeOverlay,
} from "../../../domains/explore/index.js";
import type { TrajectoryRegistry } from "../../../domains/trajectory/index.js";
import type { CollectionRouteMatcher } from "../../../primitives/paths/index.js";
import type {
  CollectionRef,
  ExploreCodeRequest,
  ExploreResponse,
  FindSimilarRequest,
  FindSymbolRequest,
  HybridSearchRequest,
  IndexMetrics,
  IndexMetricsReadOptions,
  RankChunksRequest,
  SemanticSearchRequest,
  WithCollectionSelector,
  WorkingTreeIndexTarget,
} from "../../public/dto/index.js";
import {
  CollectionListNotSupportedError,
  ContainsLiteralTooShortError,
  InvalidParameterError,
} from "../../public/errors.js";
import type { CollectionEmbeddingsResolver } from "../collection-embeddings.js";
import type { IndexHistoryAnchorResolver } from "../infra/index-history-anchor.js";
import { ExploreOps } from "../ops/explore-ops.js";
import { FederatedExploreOps } from "../ops/federated-explore-ops.js";
import { RecipeTagLineOps } from "../ops/recipe-tag-line-ops.js";
import {
  addressFamilyTargets,
  resolveSearchTargets,
  type DeclaredCollectionsReader,
  type SearchTargetInput,
  type SearchTargetResolution,
} from "../search-target-resolver.js";

/** A server wired without project groups: every `group` is unknown. */
const NO_PROJECT_GROUPS: ProjectGroupLookup = { groupMembers: () => null, groupNames: () => [] };

export interface ExploreFacadeDeps {
  qdrant: QdrantManager;
  embeddings: EmbeddingProvider;
  reranker: RerankerPort;
  registry: TrajectoryRegistry;
  collectionRegistry: RegistryLookup;
  /** Project groups a search may address (bd tea-rags-mcp-a9b3); absent → no group is known. */
  projectGroups?: ProjectGroupLookup;
  /**
   * The sub-collections a project root's collections.yml declares (bd
   * tea-rags-mcp-bp46g.7): `*` leaves registered-but-undeclared orphans out.
   * Absent → every registered child counts as declared.
   */
  declaredCollectionsOf?: DeclaredCollectionsReader;
  statsCache?: StatsCache;
  payloadSignals?: PayloadSignalDescriptor[];
  essentialKeys?: string[];
  modelGuard?: EmbeddingModelGuardPort;
  /** Per-collection provider + guard from the registry (bd tea-rags-mcp-b91f5), threaded through to ExploreOps. */
  collectionEmbeddings?: CollectionEmbeddingsResolver;
  chunkResolver?: SymbolChunkResolver;
  /** Declared visibility for find_symbol outline lines (bd tea-rags-mcp-sqqkz). */
  visibilityResolver?: SymbolVisibilityResolver;
  /** Direct ancestors for find_symbol class outlines (bd tea-rags-mcp-82cot). */
  containerAncestorResolver?: ContainerAncestorResolver;
  /** Per-language structural-signal floors, threaded through to IndexMetricsQuery. */
  signalFloors?: ReadonlyMap<string, SignalFloors>;
  /**
   * The frame of `get_index_metrics`' enrichment health for a path: the
   * provider keys of the ingest slice that serves that project, threaded
   * through to IndexMetricsQuery. Resolved per request because the slice is
   * per project (bd tea-rags-mcp-uebug).
   */
  enrichmentHealthFrameForPath?: (path: string) => readonly string[] | Promise<readonly string[]>;
  /** The `workingTree` marker source (bd tea-rags-mcp-xi2r9), threaded through to ExploreOps. */
  workingTreeOverlay?: Pick<WorkingTreeOverlay, "view">;
  /** The query clock of an index (bd tea-rags-mcp-zwu7m), threaded through to ExploreOps. */
  historyAnchor?: Pick<IndexHistoryAnchorResolver, "anchorSecOf">;
  /** find_symbol `contains:` matcher (bd tea-rags-mcp-d0z7b.6); absent → contains: is refused. */
  literalMatcher?: LiteralMatcher;
  /** The sub-collection route `contains:` narrows its hits to (bd tea-rags-mcp-vuv1h), threaded through to ExploreOps. */
  collectionRoute?: (collectionName: string, treeRoot?: string) => CollectionRouteMatcher | undefined;
}

export class ExploreFacade {
  private readonly exploreOps: ExploreOps;
  private readonly federatedExploreOps: FederatedExploreOps;
  private readonly recipeTagLineOps: RecipeTagLineOps;
  private readonly collectionRegistry: RegistryLookup;
  private readonly projectGroups: ProjectGroupLookup;
  private readonly declaredCollectionsOf?: DeclaredCollectionsReader;

  constructor(deps: ExploreFacadeDeps) {
    this.collectionRegistry = deps.collectionRegistry;
    this.projectGroups = deps.projectGroups ?? NO_PROJECT_GROUPS;
    this.declaredCollectionsOf = deps.declaredCollectionsOf;
    this.exploreOps = new ExploreOps({
      qdrant: deps.qdrant,
      embeddings: deps.embeddings,
      reranker: deps.reranker,
      registry: deps.registry,
      collectionRegistry: deps.collectionRegistry,
      statsCache: deps.statsCache,
      payloadSignals: deps.payloadSignals ?? [],
      essentialKeys: deps.essentialKeys ?? [],
      modelGuard: deps.modelGuard,
      collectionEmbeddings: deps.collectionEmbeddings,
      chunkResolver: deps.chunkResolver,
      visibilityResolver: deps.visibilityResolver,
      containerAncestorResolver: deps.containerAncestorResolver,
      signalFloors: deps.signalFloors,
      enrichmentHealthFrameForPath: deps.enrichmentHealthFrameForPath,
      workingTreeOverlay: deps.workingTreeOverlay,
      historyAnchor: deps.historyAnchor,
      literalMatcher: deps.literalMatcher,
      collectionRoute: deps.collectionRoute,
    });
    this.federatedExploreOps = new FederatedExploreOps(this.exploreOps, deps.collectionRoute);
    this.recipeTagLineOps = new RecipeTagLineOps({
      registry: this.collectionRegistry,
      projectGroups: this.projectGroups,
      declaredCollectionsOf: this.declaredCollectionsOf,
      statsCache: deps.statsCache,
    });
  }

  async semanticSearch(request: WithCollectionSelector<SemanticSearchRequest>): Promise<ExploreResponse> {
    const resolution = this.searchTargetsOf(request);
    if (resolution.kind === "federated") return this.federatedExploreOps.semanticSearch(request, resolution);
    return this.exploreOps.semanticSearch(singleCollectionRequest(request, resolution));
  }

  /**
   * Searches bound to one caller request's shared reads ({@link ExploreRequestScope}):
   * a caller running many searches for one answer probes the index and
   * measures the working tree once. The scope lives as long as the caller keeps it.
   */
  withRequestScope(scope: ExploreRequestScope): Pick<ExploreFacade, "semanticSearch"> {
    return {
      semanticSearch: async (request) => {
        const resolution = this.searchTargetsOf(request);
        if (resolution.kind === "federated") {
          throw new CollectionListNotSupportedError("semantic_search");
        }
        return this.exploreOps.semanticSearch(singleCollectionRequest(request, resolution), scope);
      },
    };
  }

  async hybridSearch(request: WithCollectionSelector<HybridSearchRequest>): Promise<ExploreResponse> {
    const resolution = this.searchTargetsOf(request);
    if (resolution.kind === "federated") return this.federatedExploreOps.hybridSearch(request, resolution);
    return this.exploreOps.hybridSearch(singleCollectionRequest(request, resolution));
  }

  async rankChunks(request: RankChunksRequest): Promise<ExploreResponse> {
    return this.exploreOps.rankChunks(request);
  }

  async searchCode(request: ExploreCodeRequest): Promise<ExploreResponse> {
    return this.exploreOps.searchCode(request);
  }

  async findSimilar(request: FindSimilarRequest): Promise<ExploreResponse> {
    validateFindSimilarRequest(request);
    return this.exploreOps.findSimilar(request);
  }

  async findSymbol(request: WithCollectionSelector<FindSymbolRequest>): Promise<ExploreResponse> {
    // The validators read no addressing field: they hold for every target alike.
    validateFindSymbolRequest(request as FindSymbolRequest);
    const resolution = this.searchTargetsOf(request);
    if (resolution.kind === "federated") {
      return this.recipeTagLineOps.withTagLine(request, await this.federatedExploreOps.findSymbol(request, resolution));
    }
    // An exact address is read where it lives — the sub-collection owning it (spec §6 Addressing).
    const family = addressFamilyTargets(this.collectionRegistry, request, this.declaredCollectionsOf);
    const singleRequest = singleCollectionRequest(request, resolution);
    return this.recipeTagLineOps.withTagLine(
      request,
      family
        ? await this.federatedExploreOps.findSymbolAtAddress(request, family, singleRequest)
        : await this.exploreOps.findSymbol(singleRequest),
    );
  }

  /** `collection`, when given, is the index read — the resolver's priority (collection > path). */
  async getIndexMetrics(path: string, collection?: string, options?: IndexMetricsReadOptions): Promise<IndexMetrics> {
    return this.exploreOps.getIndexMetrics(path, collection, options);
  }

  /** The base index a working-tree `path` is read against; undefined for an index's own checkout (D10). */
  async workingTreeIndexOf(path: string): Promise<WorkingTreeIndexTarget | undefined> {
    return this.exploreOps.workingTreeIndexOf(path);
  }

  /** What a search request addresses: one collection, or federated targets (spec §6). */
  private searchTargetsOf(request: SearchTargetInput): SearchTargetResolution {
    return resolveSearchTargets(this.collectionRegistry, this.projectGroups, request, this.declaredCollectionsOf);
  }
}

// ---------------------------------------------------------------------------
// Synchronous input validators — the only logic allowed in a facade file.
// ---------------------------------------------------------------------------

/**
 * A request `resolveSearchTargets` resolved `single`: its `collection` is one
 * name and `group` is absent, so it is the single-collection request with the
 * resolution's scalar `project` / `path` (a list of one is its element, bd
 * tea-rags-mcp-xjw2c) — `resolveCollection` rewrites a child name downstream.
 */
function singleCollectionRequest<Request extends CollectionRef>(
  request: WithCollectionSelector<Request>,
  resolution: Extract<SearchTargetResolution, { kind: "single" }>,
): Request {
  const { project: _project, path: _path, ...rest } = request;
  const { project, path } = resolution.input;
  return {
    ...rest,
    ...(project !== undefined ? { project } : {}),
    ...(path !== undefined ? { path } : {}),
  } as unknown as Request;
}

/** Addresses one find_symbol batch may carry. */
const MAX_BATCH_SYMBOLS = 20;

/** find_symbol `contains:` (bd tea-rags-mcp-d0z7b.6): 1..5 literals of 3+ chars, alone, at most 20 members a page. */
function validateContainsRequest(request: FindSymbolRequest, contains: string | string[]): void {
  if (request.symbol !== undefined || request.symbols !== undefined || request.relativePath !== undefined) {
    throw new InvalidParameterError("contains", "contains is mutually exclusive with symbol, symbols and relativePath");
  }
  if (request.rerank !== undefined) {
    throw new InvalidParameterError(
      "rerank",
      "contains answers code members before documentation, each in path / line order; it does not rerank",
    );
  }
  const literals = typeof contains === "string" ? [contains] : contains;
  if (literals.length === 0 || literals.length > CONTAINS_MAX_LITERALS) {
    throw new InvalidParameterError("contains", `takes 1..${CONTAINS_MAX_LITERALS} literals, got ${literals.length}`);
  }
  const short = literals.find((literal) => literal.length < CONTAINS_MIN_LITERAL_LENGTH);
  if (short !== undefined) throw new ContainsLiteralTooShortError(short);
  if (request.limit !== undefined && (request.limit < 1 || request.limit > CONTAINS_MAX_LIMIT)) {
    throw new InvalidParameterError("limit", `contains takes limit 1..${CONTAINS_MAX_LIMIT}, got ${request.limit}`);
  }
}

function validateFindSymbolRequest(request: FindSymbolRequest): void {
  if (request.contains !== undefined) {
    validateContainsRequest(request, request.contains);
    return;
  }
  if (request.symbols !== undefined) {
    if (request.symbol || request.relativePath) {
      throw new InvalidParameterError("symbols", "symbols is mutually exclusive with symbol and relativePath");
    }
    if (request.symbols.length === 0 || request.symbols.length > MAX_BATCH_SYMBOLS) {
      throw new InvalidParameterError(
        "symbols",
        `takes 1..${MAX_BATCH_SYMBOLS} addresses, got ${request.symbols.length}`,
      );
    }
    return;
  }
  if (request.symbol && request.relativePath) {
    throw new InvalidParameterError("symbol", "symbol and relativePath are mutually exclusive");
  }
  if (!request.symbol && !request.relativePath) {
    throw new InvalidParameterError("symbol", "either symbol or relativePath is required");
  }
}

export function validateFindSimilarRequest(request: FindSimilarRequest): void {
  const hasPositive =
    (request.positiveIds?.length ?? 0) > 0 ||
    (request.positiveCode?.filter((c) => c.trim().length > 0).length ?? 0) > 0;
  const hasNegative =
    (request.negativeIds?.length ?? 0) > 0 ||
    (request.negativeCode?.filter((c) => c.trim().length > 0).length ?? 0) > 0;

  const strategy = request.strategy ?? "best_score";
  if (strategy !== "best_score" && !hasPositive) {
    throw new InvalidQueryError(`Strategy '${strategy}' requires at least one positive input`);
  }
  if (!hasPositive && !hasNegative) {
    throw new InvalidQueryError("At least one positive or negative input is required");
  }
}

export { DomainCollectionNotFoundError as CollectionNotFoundError };
