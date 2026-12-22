/**
 * App factory — the composition root's public entrypoint (bd tea-rags-mcp-89k7k.22).
 *
 * `createApp` wires DI-provided handlers into an `App`. It lived in
 * `api/public/app.ts` until the 2026-10-04 rescan measured the stable contract
 * layer (instability 0.05) calling the unstable composition root (0.93) with
 * delta 0.87 — the largest SDP violation in the scan, `cycleWithDependents`,
 * multiplying with every new tool. Assembly is not contract: the factory moved
 * here, next to `composition.ts`, and `api/public` keeps the `App` interface as
 * a pure contract. `AppDeps` — the assembly input naming adapters and domain
 * services — followed it here (k7kmu C1). Bootstrap (and tests) reach this through the
 * api root barrel, which re-exports `createApp` — the assembly surface.
 *
 * To add a new endpoint:
 * 1. Add DTO to public/dto/<domain>.ts
 * 2. Add method to the App interface in public/app.ts
 * 3. Implement in internal/facades/ or internal/ops/
 * 4. Wire via internal/composition.ts (ops construction) + createApp() below
 * 5. Register MCP tool in src/core/api/tools/
 */

import type { GraphDbClientPool } from "../../adapters/duckdb/pool.js";
import type { EmbeddingProvider } from "../../adapters/embeddings/base.js";
import type {
  EmbeddingModelGuardPort,
  QdrantCollectionCatalog,
  QdrantCollectionLifecycle,
  QdrantPointWriter,
} from "../../adapters/qdrant/ports.js";
import { ALL_COLLECTIONS_SELECTOR } from "../../contracts/types/federated-search.js";
import type { CollectionContentType, EmbeddingIdentityDrift } from "../../contracts/types/project-config.js";
import type { CollectionEntry } from "../../contracts/types/registry.js";
import type { RerankerPort } from "../../domains/explore/reranker-port.js";
import {
  formatConsumedIndexDriftReport,
  formatIndexDriftReport,
  type IndexDriftReporter,
} from "../../domains/maintenance/drift/index.js";
import type { ProjectEnvMode } from "../../domains/maintenance/registry/index.js";
import { ConfigValueInvalidError } from "../../primitives/errors/index.js";
import type { App } from "../public/app.js";
import type { IndexStats, IndexStatus, PresetDetail, WorkingTreeIndexTarget } from "../public/dto/index.js";
import { CollectionListNotSupportedError } from "../public/errors.js";
import {
  createPathCollectionResolver as createPathCollectionResolverImpl,
  resolveBaseIndexEntry as resolveBaseIndexEntryImpl,
} from "./collection-resolver.js";
// Handler types arrive from the declaring modules directly, and the
// composition values from their own files — NOT through the api barrel: the
// barrel re-exports `createApp` from this file, so a barrel import here would
// close a runtime import cycle (bd tea-rags-mcp-54xwd.14). The old
// through-the-barrel edge (bd tea-rags-mcp-0qaht.12) predates the factory's
// move from api/public into internal/, where these are siblings. No deep
// `../public/` path beyond the contract itself is imported.
import {
  composeAppOps,
  emptyArchitectureReport,
  emptyCochangeResult,
  emptyOntologyReport,
  emptyReviewChangesResult,
  languageCapabilityGuide,
  resolveLanguageCapabilities as resolveDomainLanguageCapabilities,
  unjudgedPlannedArchitectureEdges,
  unplannedArchitectureRestructure,
  unsimulatedArchitectureRestructure,
} from "./composition.js";
import type { ExploreFacade } from "./facades/explore-facade.js";
import type { GraphFacade } from "./facades/graph-facade.js";
import type { IngestFacade } from "./facades/ingest-facade.js";
import type { ReviewFacade } from "./facades/review-facade.js";
import type { CollectionOps } from "./ops/collection-ops.js";
import { DocDriftQuery } from "./ops/doc-drift-ops.js";
import type { DocumentOps } from "./ops/document-ops.js";
import type { NamingLexiconOps } from "./ops/naming-lexicon-ops.js";
import type { OntologyReportOps } from "./ops/ontology-report-ops.js";
import { declaredIdentityDrift, type ProjectCollectionsIndexOps } from "./ops/project-collections-index-ops.js";
import type { ProjectCollectionsStatusOps, SubCollectionIndexTarget } from "./ops/project-collections-status-ops.js";
import type { ProjectRegistryOps } from "./ops/project-registry-ops.js";
import type { RecipeOps } from "./ops/recipe-ops.js";
import { reviewSectionIds as reviewSectionIdsValue } from "./ops/review-sections/index.js";
import type { TracePathOps } from "./ops/trace-path-ops.js";

// ---------------------------------------------------------------------------
// Dependency interface — what bootstrap provides to create an App. Assembly
// input, not consumer contract: it names adapters and domain services, so it
// lives beside createApp rather than in the stable api/public layer (k7kmu C1).
// ---------------------------------------------------------------------------

export interface AppDeps {
  qdrant: QdrantCollectionCatalog & QdrantCollectionLifecycle & QdrantPointWriter;
  embeddings: EmbeddingProvider;
  ingest: IngestFacade;
  /**
   * Resolves the IngestFacade an index run of `path` must use — the one built
   * from THAT project's registry env rather than from the process env. Wired by
   * bootstrap (`ProjectIngestFactory`), which is the only layer that may parse
   * config. Omitted → every run uses the process-wide `ingest` facade.
   *
   * An MCP server is long-lived with a fixed process env, so this per-request
   * lookup is the only way a project's recorded tuning can govern a run; the
   * CLI seeds the same values into its forked worker's env instead. Returns a
   * facade rather than mutating env, so concurrent runs on different projects
   * cannot clobber each other (tea-rags-mcp-pmfm4).
   */
  ingestForPath?: (path: string, options?: { mode?: ProjectEnvMode }) => IngestFacade | Promise<IngestFacade>;
  /**
   * Resolves the IngestFacade an index run of a sub-collection must use —
   * built from the child's env chain (declaration env > the parent's project
   * config > the child's stamp, else the parent's), bd tea-rags-mcp-fl2q.2.5.
   * `child.entry` omitted → the child's first index. Wired by bootstrap
   * (`ProjectIngestFactory#forCollection`). Omitted → no sub-collection runs.
   */
  ingestForCollection?: (
    child: {
      entry?: CollectionEntry;
      parent: CollectionEntry;
      declarationEnv: Record<string, string>;
      collectionType?: CollectionContentType;
    },
    options?: { mode?: ProjectEnvMode },
  ) => Promise<IngestFacade>;
  /**
   * Embedding-identity drift of an index run of `path` in `mode` — models the
   * ambient env or project config declares that the run keeps the index's own
   * against (bd tea-rags-mcp-fl2q.1.4). Wired by bootstrap
   * (`ProjectIngestFactory#identityDriftFor`). Omitted → no drift reported.
   */
  identityDriftForPath?: (path: string, options?: { mode?: ProjectEnvMode }) => EmbeddingIdentityDrift[];
  /**
   * Embedding-identity drift of a sub-collection's run under its env chain (bd
   * tea-rags-mcp-bp46g.2) — a named child's status carries it. Wired by
   * bootstrap (`ProjectIngestFactory#identityDriftForCollection`). Omitted →
   * no child status reports drift.
   */
  identityDriftForCollection?: (
    child: {
      entry?: CollectionEntry;
      parent: CollectionEntry;
      declarationEnv: Record<string, string>;
      collectionType?: CollectionContentType;
    },
    options?: { mode?: ProjectEnvMode },
  ) => EmbeddingIdentityDrift[];
  /**
   * Index orchestration of a project with sub-collections (bd
   * tea-rags-mcp-fl2q.2.7): an index run of a path it `appliesTo` runs main and
   * every declared child through it. Composed by bootstrap. Omitted → every run
   * is single-collection.
   */
  projectCollectionsIndexOps?: Pick<ProjectCollectionsIndexOps, "appliesTo" | "run" | "whenEnrichmentComplete">;
  /**
   * Sub-collection state an indexed status carries (bd tea-rags-mcp-fl2q.2.9).
   * Composed by bootstrap. Omitted → no status carries `subCollections`.
   */
  projectCollectionsStatusOps?: Pick<ProjectCollectionsStatusOps, "statusOf" | "subCollectionTargetOf">;
  /**
   * The base index a working-tree path is read against (live D10, bd
   * tea-rags-mcp-xi2r9): `getIndexStatus` of a linked worktree answers with
   * that index's status and the tree's marker, never "not indexed". Wired by
   * bootstrap to `ExploreFacade#workingTreeIndexOf`. Omitted → the path is
   * always its own index.
   */
  workingTreeIndexOf?: (path: string) => Promise<WorkingTreeIndexTarget | undefined>;
  explore: ExploreFacade;
  reranker: RerankerPort;
  driftReporter: IndexDriftReporter;
  projectRegistryOps: ProjectRegistryOps;
  quantizationScalar: boolean;
  turboQuant: boolean;
  modelGuard?: EmbeddingModelGuardPort;
  /** Optional — present when CODEGRAPH_DISABLED is unset and DuckDB is wired. */
  graphFacade?: GraphFacade;
  /** Optional — present when codegraph is wired (built in bootstrap alongside graphFacade). */
  tracePathOps?: TracePathOps;
  /** Optional — present when codegraph is wired (built in bootstrap alongside tracePathOps). */
  namingLexiconOps?: NamingLexiconOps;
  /** Optional — present when codegraph is wired (built in bootstrap alongside graphFacade). */
  ontologyReportOps?: OntologyReportOps;
  /** Built in bootstrap, which reads the declared collections; absent (bare deps) → no recipes collection is known. */
  recipeOps?: Pick<RecipeOps, "findRecipe">;
  /** Optional — present when codegraph is wired; absent → empty audit, refused acknowledgement. */
  docDriftQuery?: DocDriftQuery;
  /**
   * The diff-scoped review facade (bd tea-rags-mcp-89k7k.1.4). Built in
   * bootstrap beside `namingLexiconOps` — the review's naming section shares
   * that instance — and present only when codegraph is wired. Absent →
   * `App.reviewChanges` answers the not-built envelope
   * (`emptyReviewChangesResult`).
   */
  reviewFacade?: ReviewFacade;
  /**
   * Collection/document CRUD handlers, pre-built by the api composition root
   * (`composeAppOps` in internal/composition.ts) and injected into the
   * factory. Omitted → `createApp` composes them from the raw handles above
   * (the bare-AppDeps path tests use).
   */
  collectionOps?: CollectionOps;
  /** Same construction path as `collectionOps` — the pair shares one metadata-schema compiler. */
  documentOps?: DocumentOps;
  /**
   * Per-collection DuckDB pool — present when codegraph is wired.
   * CollectionOps uses it to delete the per-collection DuckDB file when
   * the Qdrant collection is dropped (clear / delete / force-reindex
   * paths). Omitted when codegraph is disabled — ops degrades to
   * Qdrant-only cleanup.
   */
  codegraphPool?: GraphDbClientPool;
  /**
   * Set of trajectory keys registered at composition time (from
   * `TrajectoryRegistry.getRegisteredKeys()`). Backs `App.hasProvider` —
   * MCP tool registrars consult it to skip registering tools whose
   * required provider is not loaded. Defaults to empty when omitted.
   */
  registeredProviderKeys?: ReadonlySet<string>;
}

/**
 * wireFacades — returns the pre-assembled domain facades from deps.
 *
 * Facades (ExploreFacade, IngestFacade) are constructed upstream by
 * createComposition() in api/internal/composition.ts. createApp() does not
 * instantiate them — it only exposes them through the App interface. This
 * helper exists to make the facade-vs-ops layer split explicit at the
 * composition root: the App contract has two distinct groups of dependencies,
 * and each group has its own wire-up step.
 *
 * File-private — do NOT export.
 */
function wireFacades(deps: AppDeps): { explore: ExploreFacade; ingest: IngestFacade } {
  return { explore: deps.explore, ingest: deps.ingest };
}

/**
 * wireOps — resolves the App-layer ops handlers and forwards the
 * pre-injected ProjectRegistryOps.
 *
 * Ops classes (CollectionOps, DocumentOps) own collection/document CRUD and
 * are constructed by the composition root (`composeAppOps` in
 * internal/composition.ts), arriving here via DI. The fallback composes them
 * from the raw infrastructure handles for callers that hand a bare
 * `AppDeps` (the test path). ProjectRegistryOps is supplied via deps
 * because its construction requires bootstrap-only state (the registry file
 * path).
 *
 * File-private — do NOT export.
 */
function wireOps(deps: AppDeps): {
  collection: CollectionOps;
  document: DocumentOps;
  projectRegistry: ProjectRegistryOps;
} {
  if (deps.collectionOps && deps.documentOps) {
    return {
      collection: deps.collectionOps,
      document: deps.documentOps,
      projectRegistry: deps.projectRegistryOps,
    };
  }
  const composed = composeAppOps(deps);
  return {
    collection: deps.collectionOps ?? composed.collection,
    document: deps.documentOps ?? composed.document,
    projectRegistry: deps.projectRegistryOps,
  };
}

export function createApp(deps: AppDeps): App {
  const facades = wireFacades(deps);
  const ops = wireOps(deps);
  const ranFacades = new Set<IngestFacade>();

  return {
    // -- Search — delegate to ExploreFacade --
    semanticSearch: async (req) => facades.explore.semanticSearch(req),
    hybridSearch: async (req) => facades.explore.hybridSearch(req),
    rankChunks: async (req) => facades.explore.rankChunks(req),
    searchCode: async (req) => facades.explore.searchCode(req),
    findSimilar: async (req) => facades.explore.findSimilar(req),
    findSymbol: async (req) => facades.explore.findSymbol(req),
    findRecipe: async (req) =>
      deps.recipeOps ? deps.recipeOps.findRecipe(req) : { match: "none", recipes: [], reason: "noRecipeCollections" },

    // -- Indexing — delegate to IngestFacade. The index run resolves its facade
    // per path so the project's registry env governs it. Status does too: its
    // enrichment health is framed on the slice's provider list, which a
    // project's registry env can narrow (a disabled trajectory has no row), and
    // `get_index_metrics` frames on that same per-path slice
    // (bd tea-rags-mcp-uebug). Clear reads no composition and stays on the
    // process-wide facade.
    indexCodebase: async (path, options, progress, enrichmentProgress) =>
      runIndexCodebase(deps, facades.ingest, ranFacades, path, options, progress, enrichmentProgress),
    whenEnrichmentComplete: async () => awaitEnrichmentOfRuns(deps, facades.ingest, ranFacades),
    getIndexStatus: async (path, options) => readIndexStatus(path, deps, facades.ingest, options?.collection),
    clearIndex: async (path) => facades.ingest.clearIndex(path),

    // -- Collections — delegate to CollectionOps --
    createCollection: async (req) => ops.collection.create(req),
    listCollections: async () => ops.collection.list(),
    getCollectionInfo: async (name) => ops.collection.getInfo(name),
    getCollectionMemory: async (name) => ops.collection.getMemory(name),
    deleteCollection: async (name) => ops.collection.delete(name),

    // -- Documents — delegate to DocumentOps --
    addDocuments: async (req) => ops.document.add(req),
    deleteDocuments: async (req) => ops.document.delete(req),

    // -- Index metrics --
    getIndexMetrics: async (path, options) => facades.explore.getIndexMetrics(path, undefined, options),

    // -- Schema descriptors --
    getSchemaDescriptors: () => {
      const info = deps.reranker.getDescriptorInfo();
      const tools = ["semantic_search", "hybrid_search", "search_code", "rank_chunks", "find_similar"];
      const presetNames: Record<string, string[]> = {};
      const presetDetails: Record<string, PresetDetail[]> = {};
      for (const tool of tools) {
        presetNames[tool] = deps.reranker.getPresetNames(tool);
        presetDetails[tool] = deps.reranker.getPresetDetails(tool);
      }
      return {
        presetNames,
        presetDetails,
        signalDescriptors: info.map((d) => ({ name: d.name, description: d.description })),
        payloadSignals: deps.reranker.getPayloadSignals(),
      };
    },

    // -- Drift monitoring --
    checkIndexDrift: async ({ path, collection, consume }) => {
      if (!consume) {
        const report = path
          ? await deps.driftReporter.checkByPath(path)
          : collection
            ? deps.driftReporter.checkByCollectionName(collection)
            : null;
        return report && formatIndexDriftReport(report);
      }
      const consumed = path
        ? await deps.driftReporter.checkAndConsume(path)
        : collection
          ? deps.driftReporter.checkAndConsumeByCollectionName(collection)
          : null;
      return consumed && formatConsumedIndexDriftReport(consumed);
    },

    // -- Project registry — delegate to ProjectRegistryOps --
    registerProject: async (input) => ops.projectRegistry.register(input),
    listProjects: async () => ops.projectRegistry.list(),
    getProjectListing: async (request) => ops.projectRegistry.listing(request),
    unregisterProject: async (input) => ops.projectRegistry.unregister(input),
    registerGroup: async (input) => ops.projectRegistry.registerGroup(input),
    unregisterGroup: async (input) => ops.projectRegistry.unregisterGroup(input),

    // -- Codegraph — getCallers/getCallees/findCycles delegate to GraphFacade;
    // tracePath delegates to TracePathOps. When the backing dep is undefined
    // (CODEGRAPH_DISABLED or DuckDB unavailable) surface an empty result
    // rather than crashing the tool.
    getCallers: async (req) => (deps.graphFacade ? deps.graphFacade.getCallers(req) : { callers: [] }),
    getCallees: async (req) => (deps.graphFacade ? deps.graphFacade.getCallees(req) : { callees: [] }),
    findCycles: async (req) => (deps.graphFacade ? deps.graphFacade.findCycles(req) : { cycles: [] }),
    getArchitectureReport: async (req) =>
      deps.graphFacade ? deps.graphFacade.getArchitectureReport(req) : emptyArchitectureReport(req),
    judgePlannedArchitectureEdges: async (req) =>
      deps.graphFacade ? deps.graphFacade.judgePlannedArchitectureEdges(req) : unjudgedPlannedArchitectureEdges(req),
    simulateArchitectureRestructure: async (req) =>
      deps.graphFacade
        ? deps.graphFacade.simulateArchitectureRestructure(req)
        : unsimulatedArchitectureRestructure(req),
    planArchitectureRestructure: async (req) =>
      deps.graphFacade ? deps.graphFacade.planArchitectureRestructure(req) : unplannedArchitectureRestructure(req),
    tracePath: async (req) => (deps.tracePathOps ? deps.tracePathOps.tracePath(req) : { paths: [], truncated: false }),
    getNamingLexicon: async (req) =>
      deps.namingLexiconOps ? deps.namingLexiconOps.getNamingLexicon(req) : { scope: "", byType: [], names: [] },
    getOntologyReport: async (req) =>
      deps.ontologyReportOps ? deps.ontologyReportOps.report(req) : emptyOntologyReport(req),
    reviewDocs: async (req) => (deps.docDriftQuery ? deps.docDriftQuery.reviewDocs(req) : DocDriftQuery.empty(req)),
    acknowledgeDocSections: async (req) =>
      deps.docDriftQuery ? deps.docDriftQuery.acknowledgeDocSections(req) : DocDriftQuery.refuse(req),
    findCoChanged: async (req) => (deps.graphFacade ? deps.graphFacade.findCoChanged(req) : emptyCochangeResult(req)),
    reviewChanges: async (req) =>
      deps.reviewFacade ? deps.reviewFacade.reviewChanges(req) : emptyReviewChangesResult(req),
    reviewSectionIds: () => reviewSectionIdsValue,

    // -- Domain runtime queries — the capability resolver delegates to the
    // composition-surfaced domain implementation; the lease predicate to
    // ProjectRegistryOps, the registry's collection-claimed oracle, which owns
    // that domain edge (bd tea-rags-mcp-89k7k.9). The two path-resolution
    // queries delegate to the collection resolver, whose free functions remain
    // the implementations — the registry is caller-supplied (bd
    // tea-rags-mcp-nkstp).
    resolveLanguageCapabilities: (languages) => resolveDomainLanguageCapabilities(languages),
    renderLanguageCapabilityGuide: () => languageCapabilityGuide(),
    isCollectionBuildInFlight: async (qdrant, collection, options) =>
      ops.projectRegistry.isCollectionBuildInFlight(qdrant, collection, options),
    resolveBaseIndexEntry: (registry, path) => resolveBaseIndexEntryImpl(registry, path),
    createPathCollectionResolver: (registry) => createPathCollectionResolverImpl(registry),

    // -- Provider availability — backs MCP tool-registrar gating. Source
    // of truth is `registeredProviderKeys` populated by composition from
    // `TrajectoryRegistry.getRegisteredKeys()`.
    hasProvider: (key) => (deps.registeredProviderKeys ?? EMPTY_PROVIDER_SET).has(key),
  };
}

/**
 * `getIndexStatus` for the index `path` is read against (live D10): a working
 * tree answers with its base index's status, `indexPath` and the tree's
 * marker; any other path is its own index, read through its project's facade.
 */
/**
 * An index run on the facade its project's env resolves to. A forced run
 * rebuilds, so the env may re-shape the index; every other run — a
 * `--force-enrichments` recompute included — leaves the mode to the facade
 * lookup, which keeps the index's stamp (bd tea-rags-mcp-fl2q.1.4). Drift is
 * read BEFORE the run, which re-stamps the entry, and only project config's
 * survives: the env here is a server's spawn env, its default, not this
 * project's declaration (bd tea-rags-mcp-b91f5).
 */
async function runIndexCodebase(
  deps: AppDeps,
  ingest: IngestFacade,
  ranFacades: Set<IngestFacade>,
  path: string,
  options?: Parameters<IngestFacade["indexCodebase"]>[1],
  progress?: Parameters<IngestFacade["indexCodebase"]>[2],
  enrichmentProgress?: Parameters<IngestFacade["indexCodebase"]>[3],
): Promise<IndexStats> {
  const rebuild: [{ mode: ProjectEnvMode }] | [] = options?.forceReindex ? [{ mode: "rebuild" }] : [];
  const envDrift = declaredIdentityDrift(deps.identityDriftForPath?.(path, ...rebuild)) ?? [];
  // A project with sub-collections (declared, or still registered) runs main
  // and every child through the orchestrator (bd tea-rags-mcp-fl2q.2.7).
  const collectionsOps = deps.projectCollectionsIndexOps;
  let stats: IndexStats;
  if (collectionsOps?.appliesTo(path)) {
    stats = await collectionsOps.run(path, options, progress, enrichmentProgress);
  } else {
    const facade = await (deps.ingestForPath?.(path, ...rebuild) ?? ingest);
    ranFacades.add(facade);
    stats = await facade.indexCodebase(path, options, progress, enrichmentProgress);
  }
  return envDrift.length > 0 ? { ...stats, envDrift } : stats;
}

/**
 * Enrichment of every facade an index run of this app used has settled: the
 * process facade, each per-path facade, and each collection facade of a
 * sub-collection project run.
 */
async function awaitEnrichmentOfRuns(
  deps: AppDeps,
  ingest: IngestFacade,
  ranFacades: Set<IngestFacade>,
): Promise<void> {
  const facades = new Set<IngestFacade>([ingest, ...ranFacades]);
  await Promise.all([
    ...[...facades].map(async (facade) => facade.whenEnrichmentComplete()),
    deps.projectCollectionsIndexOps?.whenEnrichmentComplete(),
  ]);
}

async function readIndexStatus(
  path: string,
  deps: AppDeps,
  ingest: IngestFacade,
  collection?: string | string[],
): Promise<IndexStatus> {
  const selectors = Array.isArray(collection) ? collection : [collection];
  if (selectors.includes(ALL_COLLECTIONS_SELECTOR)) throw new CollectionListNotSupportedError("get_index_status");
  const target = await deps.workingTreeIndexOf?.(path);
  const indexPath = target?.indexPath ?? path;
  // A named sub-collection reports ITS OWN index, read by the facade of its own
  // env chain, and no catalog of its siblings (bd tea-rags-mcp-k40h7).
  const subCollection =
    typeof collection === "string"
      ? deps.projectCollectionsStatusOps?.subCollectionTargetOf(indexPath, collection)
      : undefined;
  const status = subCollection
    ? await readSubCollectionStatus(indexPath, subCollection, deps, ingest)
    : await readProjectStatus(indexPath, deps, ingest, collection, path);
  if (!target) return status;
  return { ...status, indexPath, ...(target.workingTree ? { workingTree: target.workingTree } : {}) };
}

/** The project's own (main) status, with the catalog of its sub-collections when indexed. */
/**
 * The facade a STATUS read uses: the project's own, or — when the project's
 * registry stamp holds a value the config schema refuses — the process facade
 * (bd tea-rags-mcp-ov19c). The status read is how an operator sees the broken
 * stamp (`infraHealth.embeddingStamp`), so the stamp must not kill it; an
 * index run resolves the same facade without this fallback and refuses.
 */
async function statusReadFacade(
  resolveProjectFacade: () => Promise<IngestFacade>,
  processFacade: IngestFacade,
): Promise<IngestFacade> {
  try {
    return await resolveProjectFacade();
  } catch (err) {
    if (err instanceof ConfigValueInvalidError) return processFacade;
    throw err;
  }
}

async function readProjectStatus(
  indexPath: string,
  deps: AppDeps,
  ingest: IngestFacade,
  collection?: string | string[],
  treePath: string = indexPath,
): Promise<IndexStatus> {
  const facadeForPath = await statusReadFacade(async () => deps.ingestForPath?.(indexPath) ?? ingest, ingest);
  const own = await facadeForPath.getIndexStatus(indexPath);
  // The catalog is read at the caller's tree (bd tea-rags-mcp-gigc2): a linked
  // worktree reports its family by its own collections config.
  const subCollections =
    own.status === "indexed" ? await deps.projectCollectionsStatusOps?.statusOf(treePath, collection) : undefined;
  return subCollections ? { ...own, subCollections } : own;
}

/** One sub-collection's status: a registered child is read under its own env chain, a raw name under the path's. */
async function readSubCollectionStatus(
  indexPath: string,
  subCollection: SubCollectionIndexTarget,
  deps: AppDeps,
  ingest: IngestFacade,
): Promise<IndexStatus> {
  const facade = await statusReadFacade(
    async () =>
      subCollection.binding && deps.ingestForCollection
        ? deps.ingestForCollection(subCollection.binding)
        : (deps.ingestForPath?.(indexPath) ?? ingest),
    ingest,
  );
  const status = await facade.getIndexStatus(indexPath, { collectionName: subCollection.collectionName });
  const envDrift =
    subCollection.binding && declaredIdentityDrift(deps.identityDriftForCollection?.(subCollection.binding));
  return envDrift ? { ...status, envDrift } : status;
}

/** Shared empty set so the default-fallback branch on every hasProvider call doesn't allocate. */
const EMPTY_PROVIDER_SET: ReadonlySet<string> = new Set();
