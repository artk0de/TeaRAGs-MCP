/**
 * GraphFacade — thin orchestrator over the per-collection
 * `GraphDbClientPool` for the MCP graph tools (`get_callers`,
 * `get_callees`, `find_cycles`, `get_architecture_report`).
 *
 * Per `.claude/rules/facade-discipline.md` the facade only validates
 * input and delegates. The body is intentionally tiny — when result
 * shaping grows past 20 lines (e.g. attaching `ChunkPreview` payloads
 * from `find_symbol`), extract a `GraphOps` class. Slice 1+2's reads
 * are direct table reads so the facade itself is enough.
 *
 * Collection routing: each MCP request carries the shared
 * `{ collection, project, path }` triad (resolution priority:
 * `collection > project > path`) — same shape every other tea-rags
 * tool accepts (`find_symbol`, `semantic_search`, etc.). The facade
 * resolves it through `resolveCollection` to a Qdrant collection name
 * and pulls the per-collection DuckDB handle from the pool. When the
 * pool can't open the file (lock held by another process, or the
 * collection has never been indexed) the facade surfaces empty results
 * — the graph tool degrades gracefully instead of crashing the whole
 * MCP request. Resolution-level errors (no addressing at all, unknown
 * project alias) are typed `InputValidationError` subclasses and bubble
 * to the MCP error middleware so the caller sees a clear schema-level
 * message rather than a silent empty list.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

import type { CollectionGraphHandle, GraphDbClientPool } from "../../../adapters/duckdb/pool.js";
import type { RustcDriverPresenceProbe } from "../../../contracts/rustc-driver-status.js";
import type {
  BoundaryPolicy,
  BoundaryPolicyLookup,
  BoundaryPolicyRead,
  BoundaryRuleSet,
} from "../../../contracts/types/boundary-policy.js";
import type {
  CalleeEdge,
  FileDependencyGraph,
  InheritanceEdge,
  PersistedSymbolLineRanges,
  RelPath,
  SymbolChunkLocation,
  SymbolId,
  SymbolVisibilityRow,
} from "../../../contracts/types/codegraph.js";
import type { PhysicalCollectionName } from "../../../contracts/types/collection-identity.js";
import type { EmptyAnswerExplanation } from "../../../contracts/types/empty-answer.js";
import type { CollectionDeclaration } from "../../../contracts/types/project-config.js";
import type { RegistryLookup } from "../../../contracts/types/registry.js";
import type { WorkingTree, WorkingTreeGraphReader, WorkingTreeMarker } from "../../../contracts/types/working-tree.js";
import { recordTreeGraphState, type WorkingTreeOverlay } from "../../../domains/explore/index.js";
import { compareMroPosition } from "../../../domains/trajectory/codegraph/hierarchy-view/index.js";
import {
  resolveInheritedMemberDefiner,
  type InheritedMemberGraph,
} from "../../../domains/trajectory/codegraph/inherited-member-definer.js";
import {
  countBoundaryPermissionUses,
  listLayerOwnedLanguages,
  listLayerOwnedPaths,
  type BoundaryPermissionUse,
} from "../../../domains/trajectory/codegraph/symbols/index.js";
import { resolvePhysicalCollection, splitMethodSymbol } from "../../../primitives/ids/index.js";
import {
  buildNonProductionPathFilter,
  childScopeAmong,
  compileCollectionRoute,
} from "../../../primitives/paths/index.js";
import type {
  GetArchitecturePlannedEdgesResponse,
  GetArchitectureReportRequest,
  GetArchitectureReportResponse,
  GetArchitectureReportToolResponse,
  GetArchitectureRestructurePlanResponse,
  GetArchitectureRestructureResponse,
  GitFileMaintenanceSignals,
} from "../../public/dto/architecture.js";
import type { FindCoChangedRequest, FindCoChangedResult } from "../../public/dto/cochange.js";
import {
  CALL_TREE_MAX_DEPTH,
  type FindCyclesRequest,
  type FindCyclesResponse,
  type GetCalleesRequest,
  type GetCalleesResponse,
  type GetCallersRequest,
  type GetCallersResponse,
  type GraphNoticesField,
} from "../../public/dto/graph.js";
import { InvalidParameterError, MissingArgumentError } from "../../public/errors.js";
import {
  resolveCollection,
  resolveIndexedWorkingTree,
  resolveWorkingTree,
  type IndexExistenceCheck,
} from "../collection-resolver.js";
import { markIndexGraphAnswer } from "../infra/working-tree-graph-marks.js";
import { readWorkingTreeGraph } from "../infra/working-tree-graph-read.js";
import {
  declaredBoundaryGraphOf,
  readProductionArchitectureGraph,
  type DeclaredTestDependencyLookup,
  type IndexedFileImportLookup,
  type TreeFileTextLookup,
} from "../ops/architecture-facts.js";
import { ArchitecturePlannedEdgeOps, withPlannedEdgeBoundaries } from "../ops/architecture-planned-edge-ops.js";
import { ArchitectureReportOps, type ArchitectureReportJudgement } from "../ops/architecture-report-ops.js";
import {
  ARCHITECTURE_REPORT_STALE,
  ArchitectureReportSnapshotCache,
  architectureReportSnapshotKey,
} from "../ops/architecture-report-snapshot-cache.js";
import {
  architectureReportViewOf,
  presentArchitectureReport,
  withUnjudgedBoundariesReason,
} from "../ops/architecture-report/index.js";
import {
  ArchitectureRestructureOps,
  type ArchitectureRestructureLookups,
} from "../ops/architecture-restructure-ops.js";
import { ArchitectureRestructurePlanOps } from "../ops/architecture-restructure-plan-ops.js";
import { pageGraphRows, readCalleeTree, readCallerTree, type CallTreeReads } from "../ops/call-tree-ops.js";
import { fileDocReferencesField, symbolDocReferencesField } from "../ops/caller-doc-references.js";
import { CochangeOps } from "../ops/cochange-ops.js";
import {
  memberRollupField,
  rollUpContainerCallees,
  rollUpContainerCallers,
  type ContainerMemberLabel,
} from "../ops/container-member-rollup.js";
import { decorateCallees, decorateCallers } from "../ops/declared-visibility-lookup.js";
import { FileImportOps, normalizeRelativePath } from "../ops/file-import-ops.js";
import { rustcDriverStatusReconcilerFor, rustCycleScopeNotices } from "../ops/rustc-driver-notice.js";
import {
  SubCollectionGraphOps,
  withSubCollectionLowerBound,
  type SubCollectionRoute,
} from "../ops/sub-collection-graph-ops.js";
import { readSymbolEdgesExplained, type SymbolEdgeRead, type TestChunkProbe } from "../ops/symbol-edge-explanation.js";

export interface GraphFacadeDeps {
  pool: GraphDbClientPool;
  collectionRegistry: RegistryLookup;
  /**
   * Resolve an addressed collection name to the ACTIVE underlying collection.
   * The codegraph DuckDB files are versioned (`code_x_v4.duckdb`) while the
   * project/registry addresses the stable Qdrant alias (`code_x`); Qdrant
   * resolves the alias transparently server-side, but the codegraph pool opens
   * a DuckDB file by literal name, so the alias must be expanded to the active
   * versioned collection the write path populated — otherwise reads open the
   * empty unversioned file and return nothing. Wired to
   * `qdrant.aliases.resolveActive` in the composition root. Optional: when
   * absent (unit tests), the name is used verbatim.
   */
  resolveActiveCollection?: (collectionName: string) => Promise<PhysicalCollectionName>;
  /**
   * The module specifiers the named files declare, read from the ADDRESSED
   * collection's payload (`imports`) — Qdrant resolves an alias itself. Silent
   * coupling needs it to see an import of a file the codegraph does not walk
   * (bd tea-rags-mcp-rbnkp). Optional: absent, the report judges the codegraph
   * alone.
   */
  readImportSpecifiers?: (
    collectionName: string,
    relPaths: readonly RelPath[],
  ) => Promise<ReadonlyMap<RelPath, readonly string[]>>;
  /**
   * Whether `symbolId` is an indexed TEST chunk of the ADDRESSED collection (payload `isTest`). Test code is not
   * walked into the codegraph, so an id the graph does not hold may still be a real chunk; the empty answer
   * says so (`testChunk`) instead of `unknownSymbol`. Optional: absent, the answer stays `unknownSymbol`.
   */
  readSymbolIsTest?: (collectionName: string, symbolId: SymbolId) => Promise<boolean>;
  /**
   * One-line signatures of graph symbols from the ADDRESSED collection's payload, for the `depth > 1` call tree's
   * rows (bd tea-rags-mcp-afdpc). Optional: absent, the rows carry no signature.
   */
  readSymbolSignatures?: (collectionName: string, symbolIds: readonly SymbolId[]) => Promise<Map<SymbolId, string>>;
  /**
   * Every file's `git.file.commitCount`, read from the ADDRESSED collection's
   * payload. The main-sequence detector gates the zone of pain on it
   * (bd tea-rags-mcp-r8hme.14). Optional: absent, pain is judged on D alone.
   */
  readFileCommitCounts?: (collectionName: string) => Promise<ReadonlyMap<RelPath, number>>;
  /**
   * Every file's git maintenance readings (commit count, bug-fix rate, age),
   * read from the ADDRESSED collection's payload. The report ranks violations
   * by the maintenance cost of the files carrying them (bd
   * tea-rags-mcp-r8hme.20), and the volatility gate takes its commit counts
   * from the same read. Optional: absent, violations list in detector order.
   */
  readFileMaintenanceSignals?: (collectionName: string) => Promise<ReadonlyMap<RelPath, GitFileMaintenanceSignals>>;
  /**
   * Every indexed file's module specifiers (and whether it is a test), read from the ADDRESSED collection's
   * payload (`imports`). The report derives test support from them — files
   * only tests and other test support import (bd tea-rags-mcp-89k7k.35.3).
   * Optional: absent, nothing is excluded as test support.
   */
  readIndexedFileImports?: (collectionName: string) => ReturnType<IndexedFileImportLookup>;
  /**
   * Opens one request window around an architecture read that consumes both
   * file-level facts, so `readFileMaintenanceSignals` and `readIndexedFileImports`
   * answer from ONE index scan per call (bd tea-rags-mcp-2i7lg). Optional:
   * absent, each fact scans on its own.
   */
  withinRequest?: <T>(request: () => Promise<T>) => Promise<T>;
  /**
   * The development-only and runtime packages the manifests under a tree root
   * declare (bd tea-rags-mcp-89k7k.35.3, tea-rags-mcp-r8hme.55.1) — more evidence for the same test-support
   * exclusion. Optional: absent, the manifests add nothing.
   */
  readDeclaredTestDependencies?: (root: string) => ReturnType<DeclaredTestDependencyLookup>;
  /**
   * One file's text under a tree root (bd tea-rags-mcp-r8hme.52.19) — the
   * development roots' path literals, for the same exclusion. Optional:
   * absent, no literal names a directory.
   */
  readTreeFileText?: (root: string, relPath: RelPath) => ReturnType<TreeFileTextLookup>;
  /**
   * The boundaries declared under a tree root (bd tea-rags-mcp-r8hme.55).
   * Optional: absent (unit wiring), nothing is judged against a declaration.
   */
  readBoundaryPolicy?: BoundaryPolicyLookup;
  /**
   * The sub-collections `collections.yml` declares under a tree root; throws for
   * an invalid file. Optional: absent (unit wiring), none.
   */
  readDeclaredChildCollections?: (root: string) => readonly CollectionDeclaration[];
  /**
   * Whether files of this path's language can have file edges. Optional: absent
   * (unit wiring), every path can.
   */
  canHaveFileEdges?: (relPath: string) => boolean;
  /**
   * The `workingTree` marker source (bd tea-rags-mcp-xi2r9) for get_callers,
   * get_callees, find_cycles and get_architecture_report — and, through the
   * view's `readTreeGraph`, the tree graph they read instead of the index's
   * when the tree changed files (WTO-7). Optional: absent (unit wiring), no
   * marker and always the index graph.
   */
  workingTreeOverlay?: Pick<WorkingTreeOverlay, "view">;
  /**
   * Whether the resolved index exists — a read of one that does not is refused
   * with the typed not-found error (live round-3 D3, `resolveIndexedWorkingTree`).
   * Absent (unit wiring): not checked.
   */
  indexExists?: IndexExistenceCheck;
  /**
   * Whether a rustc driver is on disk now (bd tea-rags-mcp-hjbow.9): a
   * lower-bound notice over a persisted `unavailable` it contradicts names the
   * recompute instead of the install. Absent (unit wiring): the persisted status.
   */
  rustcDriverPresence?: RustcDriverPresenceProbe;
  /**
   * The sub-collection route (`createWorkingTreeCollectionRoute`, bd
   * tea-rags-mcp-bp46g.3): an empty answer for a target a sibling's route
   * admits names that sibling. Absent (unit wiring): no hint.
   */
  collectionRoute?: SubCollectionRoute;
}

const DEFAULT_LIMIT = 50;

/** Distinct call expressions an answer names for the callees it could not resolve to a symbol. */
const MAX_UNRESOLVED_CALL_NAMES = 5;

/** Navigation hides the irreducible untyped-dispatch residual (bd xlnub):
 *  a `dynamic` edge is shown only when uniquely narrowed (confidence 1.0).
 *  Every other edge kind (cone/exact/poly-base/registry) and legacy edges with no
 *  edgeKind are always shown. The SQL WHERE in getCalleeEdges encodes the identical
 *  rule — the two MUST stay in sync. */
export function isNavigationVisibleEdge(e: { edgeKind?: string; confidence?: number }): boolean {
  if (e.edgeKind !== "dynamic") return true;
  return (e.confidence ?? 1) >= 1;
}

interface GraphAddressing {
  collection?: string;
  project?: string;
  path?: string;
}

/** One measurement of the addressed tree — the resolved tree and, when an overlay is wired, its view. */
interface MeasuredWorkingTree {
  workingTree: WorkingTree;
  view: Awaited<ReturnType<WorkingTreeOverlay["view"]>> | undefined;
}

type GraphTarget = { kind: "symbol"; symbolId: SymbolId } | { kind: "file"; relativePath: RelPath };

/**
 * `get_callers` / `get_callees` take a symbol OR a file (bd tea-rags-mcp-gfvr8)
 * — exactly one. Both or neither is a request error, raised before any
 * collection is resolved.
 */
function graphTarget(req: { symbolId?: SymbolId; relativePath?: string }): GraphTarget {
  const hasSymbol = req.symbolId !== undefined && req.symbolId !== "";
  const hasFile = req.relativePath !== undefined && req.relativePath !== "";
  if (hasSymbol && hasFile) {
    throw new InvalidParameterError("relativePath", "pass either symbolId or relativePath, not both");
  }
  if (hasFile) return { kind: "file", relativePath: normalizeRelativePath(req.relativePath as string) };
  if (hasSymbol) return { kind: "symbol", symbolId: req.symbolId as SymbolId };
  throw new MissingArgumentError(["symbolId or relativePath"]);
}

/**
 * Read `symbolId`'s edges; when it has none, fall back to the member's definer
 * up the persisted hierarchy (bd tea-rags-mcp-63l69) — a host-class id such as
 * `Account.suspended` for a member a concern defines. An id with edges of its
 * own is answered as-is, and one with its own node is never aliased
 * (`resolveInheritedMemberDefiner` checks that). The alias walk is a fallback
 * over a read that already answered: if it fails, the direct answer stands,
 * which is exactly the pre-aliasing behaviour.
 */
async function readSymbolEdges<E>(
  graphDb: InheritedMemberGraph,
  symbolId: SymbolId,
  read: (id: SymbolId) => Promise<E[]>,
): Promise<SymbolEdgeRead<E>> {
  const direct = await read(symbolId);
  if (direct.length > 0) return { edges: direct, queriedSymbolId: symbolId };
  const definer = await resolveInheritedMemberDefiner(graphDb, symbolId).catch(() => null);
  if (definer === null) return { edges: direct, queriedSymbolId: symbolId };
  return { edges: await read(definer), queriedSymbolId: definer, resolvedSymbolId: definer };
}

/** `{ empty }` when the symbol answer explained itself (N6), `{}` otherwise. */
/**
 * Callee edges with no target symbol are call sites the resolver pinned to a file (or nothing) but to no symbol —
 * `survivor.present?`, `e.message`, attribute readers. They are not edges an agent can follow, so they leave
 * `callees` and surface as a count plus a few distinct call expressions.
 */
function unresolvedCallsField(edges: readonly CalleeEdge[]): { unresolved?: number; unresolvedCalls?: string[] } {
  const unresolved = edges.filter((e) => e.targetSymbolId === null);
  if (unresolved.length === 0) return {};
  const names = [...new Set(unresolved.map((e) => e.callExpression))].slice(0, MAX_UNRESOLVED_CALL_NAMES);
  return { unresolved: unresolved.length, unresolvedCalls: names };
}

/**
 * Call sites reaching one target symbol are one edge to an agent: the first site's row carries `count` when
 * more followed, in first-seen order. A container's rolled-up rows collapse per member+target (bd tea-rags-mcp-znzv3).
 */
function collapseCalleesByTarget<E extends CalleeEdge & ContainerMemberLabel>(
  edges: readonly E[],
): (E & { count?: number })[] {
  const byTarget = new Map<string, E & { count?: number }>();
  for (const edge of edges) {
    const key = `${edge.member ?? ""}\0${edge.targetSymbolId ?? ""}`;
    const seen = byTarget.get(key);
    if (seen) seen.count = (seen.count ?? 1) + 1;
    else byTarget.set(key, { ...edge });
  }
  return [...byTarget.values()];
}

function emptyField(read: { empty?: EmptyAnswerExplanation }): { empty?: EmptyAnswerExplanation } {
  return read.empty === undefined ? {} : { empty: read.empty };
}

/** `{ notices }` when the read earned a lower-bound notice (bd tea-rags-mcp-nknkg.1), `{}` otherwise. */
function noticesField(read: GraphNoticesField): GraphNoticesField {
  return read.notices === undefined ? {} : { notices: read.notices };
}

/** `{ resolvedSymbolId }` when the answer was aliased, `{}` otherwise — the field is omitted, never null. */
function resolvedField(read: SymbolEdgeRead<unknown>): { resolvedSymbolId?: SymbolId } {
  return read.resolvedSymbolId === undefined ? {} : { resolvedSymbolId: read.resolvedSymbolId };
}

/**
 * The reads a restructure simulation or plan takes besides the graph DB, bound
 * to the addressed collection; the plan's blast radius reads the same graph's
 * per-file transitive impact.
 */
function addressedRestructureLookups(
  deps: GraphFacadeDeps,
  request: GetArchitectureReportRequest,
  graphDb: Pick<CollectionGraphHandle["graphDb"], "getFileMetricsBulk">,
): ArchitectureRestructureLookups {
  const { readFileMaintenanceSignals } = deps;
  const { indexedFileImports, declaredTestDependencies, treeFileText } = addressedTestSupportLookups(deps, request);
  return {
    readIndexedFileImports: indexedFileImports,
    readDeclaredTestDependencies: declaredTestDependencies,
    readTreeFileText: treeFileText,
    readFileMaintenanceSignals: readFileMaintenanceSignals
      ? async () =>
          readFileMaintenanceSignals(resolveWorkingTree(deps.collectionRegistry, request).baseIndex.collectionName)
      : undefined,
    readFileTransitiveImpacts: async (relPaths) =>
      new Map([...(await graphDb.getFileMetricsBulk(relPaths))].map(([relPath, m]) => [relPath, m.transitiveImpact])),
  };
}

/**
 * The test-support lookups an architecture read takes, bound to the addressed
 * collection and checkout — the report and the planned-edge verdict read the
 * same production graph.
 */
function addressedTestSupportLookups(
  deps: GraphFacadeDeps,
  req: GetArchitectureReportRequest,
): {
  indexedFileImports?: IndexedFileImportLookup;
  declaredTestDependencies?: DeclaredTestDependencyLookup;
  treeFileText?: TreeFileTextLookup;
} {
  const { readIndexedFileImports, readDeclaredTestDependencies, readTreeFileText } = deps;
  const addressed = () => resolveWorkingTree(deps.collectionRegistry, req);
  return {
    indexedFileImports: readIndexedFileImports
      ? async () => readIndexedFileImports(addressed().baseIndex.collectionName)
      : undefined,
    declaredTestDependencies: readDeclaredTestDependencies
      ? () => {
          const { root } = addressed();
          return root ? readDeclaredTestDependencies(root) : new Set<string>();
        }
      : undefined,
    treeFileText: readTreeFileText
      ? (relPath) => {
          const { root } = addressed();
          return root ? readTreeFileText(root, relPath) : undefined;
        }
      : undefined,
  };
}

/** A layer-owned source file the judged graph does not record, with what is known of why. */
export interface LayerFileMissingFromGraph {
  relPath: string;
  /** The declared sub-collection holding it. */
  collection?: string;
  /** Why the last index run could not read or parse it. */
  failure?: string;
}

export class GraphFacade {
  private readonly architectureReport = new ArchitectureReportOps();
  /** Judged reports a `reportId` paging call reads back (bd tea-rags-mcp-00309). */
  private readonly reportSnapshots = new ArchitectureReportSnapshotCache();
  private readonly plannedEdges = new ArchitecturePlannedEdgeOps();
  private readonly restructure = new ArchitectureRestructureOps();
  private readonly restructurePlan = new ArchitectureRestructurePlanOps();
  private readonly cochange = new CochangeOps();
  private readonly fileImports = new FileImportOps();

  private readonly subCollections: SubCollectionGraphOps;

  constructor(private readonly deps: GraphFacadeDeps) {
    this.subCollections = new SubCollectionGraphOps(
      deps.collectionRegistry,
      deps.collectionRoute,
      async (name, id) =>
        this.readGraph(
          name,
          async (handle) =>
            (await handle.graphDb.getSymbolVisibilities([id])).find((row) => row.symbolId === id)?.relPath,
          undefined,
        ).catch(() => undefined),
      // The same name→physical expansion `readGraph` opens a database by.
      async (name) =>
        deps.pool.hasDatabase(
          deps.resolveActiveCollection
            ? await deps.resolveActiveCollection(name).catch(() => resolvePhysicalCollection(name, []))
            : resolvePhysicalCollection(name, []),
        ),
    );
  }

  /**
   * Resolve the request's address triad ({ collection, project, path }) to a
   * Qdrant collection name via the registry (resolution-level errors propagate
   * as typed `InputValidationError` so the MCP middleware surfaces them), then
   * acquire a per-collection READ handle and run `fn` against it, always closing
   * the handle afterwards. Reads route through `pool.acquireReader` — mode-aware:
   * in production a daemon client that PROXIES the read through the daemon's own
   * RW connection (DuckDB's RW lock is process-exclusive, so a cross-process
   * READ_ONLY attach throws "Conflicting lock is held" while the daemon holds
   * RW); in direct/test mode an in-process READ_ONLY attach. The handle is
   * NON-cached and MUST be closed, so every read opens-queries-closes in one
   * bounded scope. Returns `fallback` only when the collection has no graph
   * database at all; an acquire failure on a database that exists (daemon
   * unreachable, lock held, unreadable or corrupt file) is rethrown.
   */
  private async withReadHandle<T>(
    addr: GraphAddressing,
    fn: (handle: CollectionGraphHandle) => Promise<T>,
    fallback: T,
    readTreeGraph?: WorkingTreeGraphReader,
  ): Promise<T> {
    const { collectionName } = resolveWorkingTree(this.deps.collectionRegistry, addr).baseIndex;
    const tree = await readWorkingTreeGraph(readTreeGraph, this.deps.pool, fn);
    return tree.kind === "tree" ? tree.value : this.readGraph(collectionName, fn, fallback);
  }

  /**
   * {@link withReadHandle} for the answers that carry the `workingTree` marker
   * (bd tea-rags-mcp-xi2r9): the tree is measured first, a non-empty delta is
   * read from the tree's graph when it is built (WTO-7), and the marker — with
   * the tree-graph state that decided the read — rides on whatever the read
   * returns, the no-graph fallback included. The overlay never rejects; a read
   * failure still throws.
   */
  private async withMarkedReadHandle<T extends object>(
    addr: GraphAddressing,
    fn: (handle: CollectionGraphHandle) => Promise<T>,
    fallback: T,
    graph: "tree" | "index" = "tree",
    symbolId?: SymbolId,
  ): Promise<T & { workingTree?: WorkingTreeMarker }> {
    return this.readMeasuredTree(await this.measureWorkingTree(addr), fn, fallback, graph, symbolId);
  }

  /**
   * The measuring half of {@link withMarkedReadHandle}: resolve the addressed
   * tree and let the overlay measure it (which also starts its tree-graph
   * build). Split out so one measurement can serve a caller's own use of the
   * marker — the report snapshot key (bd tea-rags-mcp-00309) — and the read.
   */
  private async measureWorkingTree(addr: GraphAddressing): Promise<MeasuredWorkingTree> {
    const workingTree = await resolveIndexedWorkingTree(this.deps.collectionRegistry, addr, this.deps.indexExists);
    const view = await this.deps.workingTreeOverlay?.view(workingTree, addr.project);
    return { workingTree, view };
  }

  /**
   * The reading half of {@link withMarkedReadHandle}, over a tree already
   * measured. An index-graph answer for a tree whose graph was unavailable
   * carries the marks of `markIndexGraphAnswer` (bd tea-rags-mcp-07b9w);
   * `symbolId` = the queried symbol, when the request named one.
   */
  private async readMeasuredTree<T extends object>(
    measured: MeasuredWorkingTree,
    fn: (handle: CollectionGraphHandle) => Promise<T>,
    fallback: T,
    graph: "tree" | "index" = "tree",
    symbolId?: SymbolId,
  ): Promise<T & { workingTree?: WorkingTreeMarker }> {
    const { workingTree, view } = measured;
    // `index`: the answer is a property of the INDEX's history, which a working
    // tree adds nothing to — the tree graph is never asked, and the marker
    // claims no floor and names no unavailability (live D9).
    const tree =
      graph === "tree"
        ? await readWorkingTreeGraph(view?.readTreeGraph, this.deps.pool, fn, view?.remainingWaitMs)
        : ({ kind: "base" } as const);
    const result =
      tree.kind === "tree" ? tree.value : await this.readGraph(workingTree.baseIndex.collectionName, fn, fallback);
    if (!view) return result;
    const state = "state" in tree ? tree.state : undefined;
    if (state) recordTreeGraphState(view.marker, state);
    const marked = tree.kind === "base" ? await markIndexGraphAnswer(result, view, state, symbolId) : result;
    return { ...marked, workingTree: view.marker };
  }

  private async readGraph<T>(
    collectionName: string,
    fn: (handle: CollectionGraphHandle) => Promise<T>,
    fallback: T,
  ): Promise<T> {
    // Expand a Qdrant alias to the active versioned collection so the codegraph
    // pool opens the DuckDB file the write path actually populated (see
    // resolveActiveCollection doc). No resolver, or a failed one, falls back to
    // the addressed name resolved against no aliases, rather than aborting the read.
    const activePhysicalCollectionName = this.deps.resolveActiveCollection
      ? await this.deps
          .resolveActiveCollection(collectionName)
          .catch(() => resolvePhysicalCollection(collectionName, []))
      : resolvePhysicalCollection(collectionName, []);
    let handle: CollectionGraphHandle | undefined;
    try {
      handle = await this.deps.pool.acquireReader(activePhysicalCollectionName);
    } catch (err) {
      // An empty edge list is an assertion about the code, and callers act on
      // it. Returning one for a graph we simply could not open made a read
      // failure indistinguishable from "this symbol has no callers" — which is
      // exactly how a stale graph got mistaken for a modelling limitation.
      // A collection with no graph database was never indexed with codegraph,
      // so empty IS the honest answer there and the "codegraph optional"
      // guarantee still holds; anything else (lock held, daemon unreachable,
      // corrupt file) is a failure the caller must be told about.
      if (this.deps.pool.hasDatabase(activePhysicalCollectionName)) throw err;
      return fallback;
    }
    try {
      return await fn(handle);
    } finally {
      await handle.graphDb.close().catch(() => undefined);
    }
  }

  /** The test-chunk probe bound to the addressed collection; absent when the dep is not wired. */
  private testChunkProbe(req: GetCallersRequest | GetCalleesRequest): TestChunkProbe | undefined {
    const { readSymbolIsTest } = this.deps;
    if (!readSymbolIsTest) return undefined;
    return async (symbolId) =>
      readSymbolIsTest(resolveWorkingTree(this.deps.collectionRegistry, req).baseIndex.collectionName, symbolId);
  }

  async getCallers(req: GetCallersRequest): Promise<GetCallersResponse> {
    return this.withSubCollectionContext(req, await this.readCallers(req), graphTarget(req));
  }

  private async readCallers(req: GetCallersRequest): Promise<GetCallersResponse> {
    const target = graphTarget(req);
    const depth = validateGraphDepthRequest(req, target.kind);
    if (target.kind === "file") {
      if (req.includeAmbiguous) {
        throw new InvalidParameterError("includeAmbiguous", "applies to a symbolId target only, not to relativePath");
      }
      const limit = req.limit ?? DEFAULT_LIMIT;
      return this.withMarkedReadHandle(
        req,
        async (handle) => {
          const answer = await this.fileImports.importers(handle.graphDb, target.relativePath, limit, req.offset);
          if (!req.includeDocReferences) return answer;
          const docs = await fileDocReferencesField(handle.graphDb, answer.relativePath);
          if (docs.docReferences === undefined) return answer;
          // A doc file is no graph node, but its citers answer the question (bd tea-rags-mcp-ymf05).
          const { empty: _empty, message: _message, ...importers } = answer;
          return { ...importers, ...docs };
        },
        FileImportOps.emptyImporters(target.relativePath),
      );
    }
    const { symbolId } = target;
    return this.withMarkedReadHandle(
      req,
      async (handle) => {
        const own = await readSymbolEdgesExplained(
          handle.graphDb,
          symbolId,
          async (id) => readSymbolEdges(handle.graphDb, id, async (target) => handle.graphDb.getCallers(target)),
          "callers",
          this.testChunkProbe(req),
          rustcDriverStatusReconcilerFor(this.deps.rustcDriverPresence, req),
        );
        const read = await rollUpContainerCallers(handle.graphDb, own, isNavigationVisibleEdge);
        const resolved = {
          ...resolvedField(read),
          ...emptyField(read),
          ...noticesField(read),
          ...memberRollupField(read),
        };
        if (depth > 1) {
          const tree = await readCallerTree(read.queriedSymbolId, read.edges, this.callTreeReads(handle, req), {
            ...req,
            depth,
          });
          return {
            ...resolved,
            ...tree,
            ...(req.includeDocReferences ? await symbolDocReferencesField(handle.graphDb, read.queriedSymbolId) : {}),
          };
        }
        const page = pageGraphRows(read.edges.filter(isNavigationVisibleEdge), req.offset, req.limit ?? DEFAULT_LIMIT);
        const visible = page.rows;
        const truncated = page.truncated ? { truncated: page.truncated } : {};
        // Declared visibility of the queried symbol and every caller, one
        // batched read (bd tea-rags-mcp-sqqkz); unknown levels leave the field out.
        const { queried, callers } = await decorateCallers(handle.graphDb, read.queriedSymbolId, visible);
        // Doc references are opt-in (bd tea-rags-mcp-fljqi): no flag, no doc-table read.
        const docs = req.includeDocReferences
          ? await symbolDocReferencesField(handle.graphDb, read.queriedSymbolId)
          : {};
        // Lazy ambiguous expansion (bd f2jsb A4) — opt-in only, and only when
        // the target has a member segment (text after the last `#` or `.`,
        // per symbolid-convention; splitMethodSymbol is the adapter's own
        // parser, so the lookup key matches what cg_ambiguous_fanout.member
        // was persisted under). Bare symbols skip the lookup; the DEFAULT
        // (flag absent) response stays byte-identical to the pre-flag shape.
        const member = req.includeAmbiguous ? splitMethodSymbol(symbolId)?.member : undefined;
        if (member === undefined) return { ...resolved, ...queried, callers, ...docs, ...truncated };
        const sites = await handle.graphDb.getAmbiguousCallersByMember(member);
        return {
          ...resolved,
          ...queried,
          callers,
          ambiguousCallers: sites.map((s) => ({
            sourceSymbolId: s.sourceSymbolId,
            sourceRelPath: s.sourceRelPath,
            callExpression: s.callExpression,
            candidateCount: s.candidateCount,
          })),
          ...docs,
          ...truncated,
        };
      },
      { callers: [] },
      "tree",
      symbolId,
    );
  }

  async getCallees(req: GetCalleesRequest): Promise<GetCalleesResponse> {
    return this.withSubCollectionContext(req, await this.readCallees(req), graphTarget(req));
  }

  /**
   * A graph answer in its project's sub-collection context: an empty answer for
   * a target routed to a sibling names that sibling (bd tea-rags-mcp-bp46g.3),
   * and a code / tests sibling adds the lower-bound notice (bp46g.12). The
   * collection is resolved only when some project declares a sub-collection.
   */
  private async withSubCollectionContext<T extends { empty?: EmptyAnswerExplanation; notices?: string[] }>(
    req: GraphAddressing,
    answer: T,
    target?: GraphTarget,
  ): Promise<T> {
    if (!this.subCollections.anySubCollections()) return answer;
    const workingTree = resolveWorkingTree(this.deps.collectionRegistry, req);
    const { collectionName } = workingTree.baseIndex;
    // A child with no graph answered from the no-graph fallback: say why and name main (bd tea-rags-mcp-8q6st).
    const missingGraph = await this.subCollections.explainMissingGraph(collectionName);
    if (missingGraph) return { ...answer, empty: missingGraph };
    const empty = target
      ? await this.subCollections.explainEmpty(answer.empty, collectionName, target, workingTree.root || undefined)
      : answer.empty;
    const explained = empty === answer.empty || empty === undefined ? answer : { ...answer, empty };
    return withSubCollectionLowerBound(this.deps.collectionRegistry, collectionName, explained);
  }

  private async readCallees(req: GetCalleesRequest): Promise<GetCalleesResponse> {
    const target = graphTarget(req);
    const depth = validateGraphDepthRequest(req, target.kind);
    if (target.kind === "file") {
      const limit = req.limit ?? DEFAULT_LIMIT;
      return this.withMarkedReadHandle(
        req,
        async (handle) => this.fileImports.imports(handle.graphDb, target.relativePath, limit, req.offset),
        FileImportOps.emptyImports(target.relativePath),
      );
    }
    const { symbolId } = target;
    return this.withMarkedReadHandle(
      req,
      async (handle) => {
        const own = await readSymbolEdgesExplained(
          handle.graphDb,
          symbolId,
          async (id) => readSymbolEdges(handle.graphDb, id, async (target) => handle.graphDb.getCallees(target)),
          "callees",
          this.testChunkProbe(req),
          rustcDriverStatusReconcilerFor(this.deps.rustcDriverPresence, req),
        );
        const read = await rollUpContainerCallees(handle.graphDb, own, isNavigationVisibleEdge);
        if (depth > 1) {
          const tree = await readCalleeTree(read.queriedSymbolId, read.edges, this.callTreeReads(handle, req), {
            ...req,
            depth,
          });
          return {
            ...resolvedField(read),
            ...tree,
            ...emptyField(read),
            ...noticesField(read),
            ...memberRollupField(read),
          };
        }
        const visible = read.edges.filter(isNavigationVisibleEdge);
        const page = pageGraphRows(
          collapseCalleesByTarget(visible.filter((e) => e.targetSymbolId !== null)),
          req.offset,
          req.limit ?? DEFAULT_LIMIT,
        );
        return {
          ...resolvedField(read),
          callees: await decorateCallees(handle.graphDb, page.rows),
          ...unresolvedCallsField(visible),
          ...emptyField(read),
          ...noticesField(read),
          ...memberRollupField(read),
          ...(page.truncated ? { truncated: page.truncated } : {}),
        };
      },
      { callees: [] },
      "tree",
      symbolId,
    );
  }

  /** The call tree's reads over this request's graph handle; signatures from the addressed collection's payload. */
  private callTreeReads(handle: CollectionGraphHandle, req: GetCallersRequest | GetCalleesRequest): CallTreeReads {
    const { readSymbolSignatures } = this.deps;
    return {
      readCalleesBulk: async (ids) => handle.graphDb.getCalleesBulk(ids),
      readCallersBulk: async (ids) => handle.graphDb.getCallersBulk(ids),
      isVisible: isNavigationVisibleEdge,
      ...(readSymbolSignatures && {
        readSignatures: async (ids: readonly SymbolId[]) =>
          readSymbolSignatures(resolveWorkingTree(this.deps.collectionRegistry, req).baseIndex.collectionName, ids),
      }),
    };
  }

  /**
   * The chunk covering `symbolId`, for find_symbol's codegraph hop. Handed the
   * request's tree-graph reader, a working tree with a built graph is answered
   * from it (WTO-7); the caller records the state it was handed on its marker.
   */
  async resolveSymbolChunk(
    addr: GraphAddressing,
    symbolId: SymbolId,
    readTreeGraph?: WorkingTreeGraphReader,
  ): Promise<SymbolChunkLocation | null> {
    return this.withReadHandle(addr, async (handle) => handle.graphDb.findSymbolChunk(symbolId), null, readTreeGraph);
  }

  /**
   * {@link resolveSymbolChunk} for many ids in ONE graph read (bd
   * tea-rags-mcp-4qdj0) — a find_symbol batch's probe-id prefetch. Same handle,
   * same tree-graph routing; no graph answers every id `null`, as the per-id
   * call does.
   */
  async resolveSymbolChunks(
    addr: GraphAddressing,
    symbolIds: readonly SymbolId[],
    readTreeGraph?: WorkingTreeGraphReader,
  ): Promise<Map<SymbolId, SymbolChunkLocation | null>> {
    const entries = await this.withReadHandle(
      addr,
      async (handle) => handle.graphDb.findSymbolChunks(symbolIds),
      symbolIds.map((symbolId) => ({ symbolId, location: null })),
      readTreeGraph,
    );
    return new Map(entries.map((entry) => [entry.symbolId, entry.location]));
  }

  /**
   * The tree graph's symbol line ranges of `relPaths`, for find_symbol to place
   * a collapsed symbol of a changed file on the tree's rows (live D1). Read
   * from the TREE graph only: `null` when it is not built — the index graph's
   * ranges of a changed file describe another commit.
   */
  async readTreeSymbolLineRanges(
    addr: GraphAddressing,
    relPaths: readonly RelPath[],
    readTreeGraph: WorkingTreeGraphReader,
  ): Promise<ReadonlyMap<RelPath, PersistedSymbolLineRanges> | null> {
    const tree = await readWorkingTreeGraph(readTreeGraph, this.deps.pool, async (handle) =>
      handle.graphDb.getSymbolLineRangesBulk(relPaths),
    );
    return tree.kind === "tree" ? tree.value : null;
  }

  /**
   * Raw declared-visibility rows for the find_symbol outline (bd
   * tea-rags-mcp-sqqkz). Keeps `withReadHandle`'s contract — throws when a graph
   * exists but cannot be read, `[]` when there is none — and leaves degrading to
   * the caller, which owns whether a missing decoration is acceptable. Read from
   * the tree graph like {@link resolveSymbolChunk}.
   */
  async getSymbolVisibilities(
    addr: GraphAddressing,
    symbolIds: readonly SymbolId[],
    readTreeGraph?: WorkingTreeGraphReader,
  ): Promise<SymbolVisibilityRow[]> {
    return this.withReadHandle(
      addr,
      async (handle) => handle.graphDb.getSymbolVisibilities(symbolIds),
      [],
      readTreeGraph,
    );
  }

  /**
   * Direct ancestors of each container the find_symbol class outline names (bd
   * tea-rags-mcp-82cot), in MRO order per container — the order
   * `compareMroPosition` gives the ancestors of one type. Same read contract as
   * {@link getSymbolVisibilities}: throws when a graph exists but cannot be
   * read, `[]` when there is none.
   */
  async getContainerAncestors(
    addr: GraphAddressing,
    symbolIds: readonly SymbolId[],
    readTreeGraph?: WorkingTreeGraphReader,
  ): Promise<InheritanceEdge[]> {
    return this.withReadHandle(
      addr,
      async (handle) => {
        const position = (e: InheritanceEdge) => ({ kind: e.kind, ordinal: e.ordinal ?? 0 });
        const out: InheritanceEdge[] = [];
        for (const symbolId of symbolIds) {
          const edges = await handle.graphDb.getSupertypes(symbolId);
          out.push(...[...edges].sort((a, b) => compareMroPosition(position(a), position(b))));
        }
        return out;
      },
      [],
      readTreeGraph,
    );
  }

  async getArchitectureReport(req: GetArchitectureReportRequest): Promise<GetArchitectureReportToolResponse> {
    const { readImportSpecifiers, readFileCommitCounts, readFileMaintenanceSignals } = this.deps;
    const addressedCollection = () => resolveWorkingTree(this.deps.collectionRegistry, req).baseIndex.collectionName;
    const importSpecifiers = readImportSpecifiers
      ? async (relPaths: readonly RelPath[]) => readImportSpecifiers(addressedCollection(), relPaths)
      : undefined;
    const fileCommitCounts = readFileCommitCounts ? async () => readFileCommitCounts(addressedCollection()) : undefined;
    const maintenanceSignals = readFileMaintenanceSignals
      ? async () => readFileMaintenanceSignals(addressedCollection())
      : undefined;
    const { indexedFileImports, declaredTestDependencies, treeFileText } = addressedTestSupportLookups(this.deps, req);
    const report = await this.inRequestWindow(async () => {
      // One tree measurement serves the snapshot key and the read (bd tea-rags-mcp-00309).
      const measured = await this.measureWorkingTree(req);
      const marker = measured.view?.marker;
      const boundaries = this.declaredBoundariesOf(measured.workingTree.root);
      const boundaryPolicy = boundaries?.state === "declared" ? boundaries.policy : undefined;
      const snapshotKey = architectureReportSnapshotKey(
        measured.workingTree.baseIndex.collectionName,
        marker,
        req,
        boundaryPolicy,
      );
      const withBoundaries = (answer: GetArchitectureReportResponse) =>
        withUnjudgedBoundariesReason(answer, boundaries, req.detectors?.includes("declaredBoundaries") === true);
      const markerField = marker ? { workingTree: marker } : {};
      if (req.reportId !== undefined) {
        const held = this.reportSnapshots.lookup(req.reportId, snapshotKey);
        if (!held) return { ...ArchitectureReportOps.empty(req), empty: ARCHITECTURE_REPORT_STALE, ...markerField };
        return withBoundaries({
          reportId: req.reportId,
          ...this.architectureReport.shapeResponse(held, req),
          ...markerField,
        });
      }
      const { judgement, workingTree } = await this.readMeasuredTree<{ judgement?: ArchitectureReportJudgement }>(
        measured,
        async (handle) => ({
          judgement: await this.architectureReport.buildJudgement(handle.graphDb, req, {
            readImportSpecifiers: importSpecifiers,
            readFileCommitCounts: fileCommitCounts,
            readFileMaintenanceSignals: maintenanceSignals,
            readIndexedFileImports: indexedFileImports,
            readDeclaredTestDependencies: declaredTestDependencies,
            readTreeFileText: treeFileText,
            boundaryPolicy,
          }),
        }),
        {},
      );
      const treeField = workingTree ? { workingTree } : {};
      if (!judgement) return withBoundaries({ ...ArchitectureReportOps.empty(req), ...treeField });
      const reportId = this.reportSnapshots.hold(snapshotKey, judgement);
      return withBoundaries({ reportId, ...this.architectureReport.shapeResponse(judgement, req), ...treeField });
    });
    // Tool view only (bd tea-rags-mcp-9ah49): every other reader keeps the flat report;
    // the held reportId (bd tea-rags-mcp-00309) rides into the view so `next` pages the same judgement.
    return presentArchitectureReport(report, architectureReportViewOf(req, report.reportId), report.workingTree);
  }

  /**
   * How many file edges each permission of `ruleSet` lets through, over the
   * graph the report judges; `undefined` without a codegraph. For the draft of
   * `tea-rags boundaries import`, which no `boundaries.yml` declares yet.
   */
  async countBoundaryPermissionUses(
    addr: GraphAddressing,
    ruleSet: BoundaryRuleSet,
  ): Promise<BoundaryPermissionUse[] | undefined> {
    const graph = await this.readProductionGraph(addr, { ruleSets: [ruleSet] });
    return graph && countBoundaryPermissionUses(graph, ruleSet);
  }

  /**
   * The languages of the files the report judges, layer-owned test support
   * included, sorted; `undefined` without a codegraph. The report's own lists leave out a language no layer owns a
   * file of, and one whose edges no rule set judges.
   */
  async listProductionLanguages(addr: GraphAddressing): Promise<string[] | undefined> {
    const boundaries = this.declaredBoundariesOf(resolveWorkingTree(this.deps.collectionRegistry, addr).root);
    const graph = await this.readProductionGraph(
      addr,
      boundaries?.state === "declared" ? boundaries.policy : undefined,
    );
    return graph && [...new Set(graph.files.map(({ language }) => language))].sort();
  }

  /**
   * The languages of the files a layer of the addressed tree's declaration owns,
   * sorted; `undefined` without a codegraph or a valid declaration.
   */
  async listLayerOwnedLanguages(addr: GraphAddressing): Promise<string[] | undefined> {
    const boundaries = this.declaredBoundariesOf(resolveWorkingTree(this.deps.collectionRegistry, addr).root);
    if (boundaries?.state !== "declared") return undefined;
    const graph = await this.readProductionGraph(addr, boundaries.policy);
    return graph && listLayerOwnedLanguages(graph, boundaries.policy);
  }

  /**
   * The code files the addressed tree changed against its index, deleted ones
   * included; `undefined` when the tree could not be measured.
   */
  async listChangedCodeFiles(addr: GraphAddressing): Promise<readonly string[] | undefined> {
    const changed = (await this.measureWorkingTree(addr)).view?.changedCodePaths;
    return changed?.filter((path) => this.deps.canHaveFileEdges?.(path) ?? true);
  }

  /**
   * The source files a layer of the tree's declaration owns and the graph the
   * report judges does not record, so their imports were not judged. Every file
   * an index run gives the graph has a row there, an empty one included.
   * `listMissingFiles` answers which files of the tree such a run would record
   * besides the given ones; a file the report leaves out by its path does not
   * count.
   */
  async listLayerFilesMissingFromGraph(
    addr: GraphAddressing,
    listMissingFiles: (
      collectionName: string,
      recordedPaths: ReadonlySet<string>,
    ) => Promise<readonly { relPath: string; failure?: string }[]>,
  ): Promise<LayerFileMissingFromGraph[]> {
    const { root, baseIndex } = resolveWorkingTree(this.deps.collectionRegistry, addr);
    const boundaries = this.declaredBoundariesOf(root);
    if (boundaries?.state !== "declared") return [];
    const { recordedPaths } = await this.withMarkedReadHandle<{ recordedPaths?: ReadonlySet<string> }>(
      addr,
      async ({ graphDb }) => ({
        recordedPaths: new Set((await graphDb.listFileContentHashes()).map(({ relPath }) => relPath)),
      }),
      {},
    );
    if (!recordedPaths) return [];

    const nonProduction = buildNonProductionPathFilter();
    const sources = (await listMissingFiles(baseIndex.collectionName, recordedPaths)).filter(
      ({ relPath }) => (this.deps.canHaveFileEdges?.(relPath) ?? true) && !nonProduction.ignores(relPath),
    );
    const owned = new Set(
      listLayerOwnedPaths(
        sources.map(({ relPath }) => relPath),
        boundaries.policy,
      ),
    );
    const declarations = this.deps.readDeclaredChildCollections?.(root) ?? [];
    const routes = declarations.map((declaration) => ({
      collection: declaration.name,
      holds: compileCollectionRoute({ kind: "child", scope: childScopeAmong(declaration, declarations) }),
    }));
    return sources
      .filter(({ relPath }) => owned.has(relPath))
      .map(({ relPath, failure }) => {
        const collection = routes.find(({ holds }) => holds(relPath))?.collection;
        return { relPath, ...(collection ? { collection } : {}), ...(failure ? { failure } : {}) };
      });
  }

  /** With a `policy`, the graph its declared boundaries are judged over. */
  private async readProductionGraph(
    addr: GraphAddressing,
    policy?: BoundaryPolicy,
  ): Promise<FileDependencyGraph | undefined> {
    const { indexedFileImports, declaredTestDependencies, treeFileText } = addressedTestSupportLookups(this.deps, addr);
    const { graph } = await this.withMarkedReadHandle<{ graph?: FileDependencyGraph }>(
      addr,
      async (handle) => {
        const production = await readProductionArchitectureGraph(
          handle.graphDb,
          indexedFileImports,
          declaredTestDependencies,
          treeFileText,
        );
        return { graph: (policy ? declaredBoundaryGraphOf(production, policy) : production).graph };
      },
      {},
    );
    return graph;
  }

  /** The declaration of the tree at `root`; `undefined` when the root is unknown or no lookup is wired. */
  private declaredBoundariesOf(root: string): BoundaryPolicyRead | undefined {
    return root === "" ? undefined : this.deps.readBoundaryPolicy?.(root);
  }

  /**
   * `get_architecture_report` planned-edges mode (bd tea-rags-mcp-xb669.2):
   * the verdicts are judged against the INDEXED graph, never the working
   * tree's — a planned edge must not be its own precedent. The declared
   * boundaries come from the working tree: a rule edited there already holds.
   */
  async judgePlannedArchitectureEdges(req: GetArchitectureReportRequest): Promise<GetArchitecturePlannedEdgesResponse> {
    const fallback = ArchitecturePlannedEdgeOps.unavailable(req);
    const { indexedFileImports, declaredTestDependencies, treeFileText } = addressedTestSupportLookups(this.deps, req);
    const response = await this.withMarkedReadHandle(
      req,
      async (handle) =>
        this.plannedEdges.judge(handle.graphDb, req, indexedFileImports, declaredTestDependencies, treeFileText),
      fallback,
      "index",
    );
    const { root } = resolveWorkingTree(this.deps.collectionRegistry, req);
    return withPlannedEdgeBoundaries(response, this.declaredBoundariesOf(root));
  }

  /**
   * `get_architecture_report` restructure mode (bd tea-rags-mcp-r8hme.21):
   * the hypothesis is judged over the same graph the report reads, so its
   * base run is the report the caller is looking at.
   */
  async simulateArchitectureRestructure(
    req: GetArchitectureReportRequest,
  ): Promise<GetArchitectureRestructureResponse> {
    const fallback = ArchitectureRestructureOps.unavailable(req);
    return this.inRequestWindow(async () =>
      this.withMarkedReadHandle(
        req,
        async (handle) =>
          this.restructure.simulate(handle.graphDb, req, addressedRestructureLookups(this.deps, req, handle.graphDb)),
        fallback,
      ),
    );
  }

  /**
   * `get_architecture_report` restructurePlan mode (bd tea-rags-mcp-cm9gt.2):
   * candidates ordered greedily over the same graph the report reads.
   */
  async planArchitectureRestructure(
    request: GetArchitectureReportRequest,
  ): Promise<GetArchitectureRestructurePlanResponse> {
    const fallback = ArchitectureRestructurePlanOps.unavailable(request);
    return this.inRequestWindow(async () =>
      this.withMarkedReadHandle(
        request,
        async (handle) =>
          this.restructurePlan.plan(
            handle.graphDb,
            request,
            addressedRestructureLookups(this.deps, request, handle.graphDb),
          ),
        fallback,
      ),
    );
  }

  /** Runs `request` inside the wired request window, or bare when none is wired. */
  private async inRequestWindow<T>(request: () => Promise<T>): Promise<T> {
    const { withinRequest } = this.deps;
    return withinRequest ? withinRequest(request) : request();
  }

  /**
   * `find_co_changed` (bd tea-rags-mcp-l1ot.1) — co-change partners from the
   * temporal sub-graph. The addressed project's root becomes the liveness
   * predicate: a partner deleted from the working tree after the last build
   * never surfaces. The guard applies to partners only — a queried file's own
   * history stays answerable even when the file itself is gone. Co-change is
   * commit history, so it reads the index's graph whatever the tree holds, and
   * carries the `workingTree` marker naming the tree it answered beside (D9).
   */
  async findCoChanged(req: FindCoChangedRequest): Promise<FindCoChangedResult> {
    if (req.files.length === 0) throw new MissingArgumentError(["files"]);
    const { path } = resolveCollection(this.deps.collectionRegistry, req);
    const pathExists = path ? (relPath: RelPath) => existsSync(join(path, relPath)) : undefined;
    return this.withMarkedReadHandle(
      req,
      async (handle) => this.cochange.find(handle.graphDb, req, pathExists),
      CochangeOps.empty(req.files.map(normalizeRelativePath)),
      "index",
    );
  }

  async findCycles(req: FindCyclesRequest): Promise<FindCyclesResponse> {
    return this.withSubCollectionContext(req, await this.readCycles(req));
  }

  private async readCycles(req: FindCyclesRequest): Promise<FindCyclesResponse> {
    return this.withMarkedReadHandle(
      req,
      async (handle) => {
        const entries = await handle.graphDb.findCycles(req.scope, req.pathPattern);
        return {
          cycles: entries.map((e) => ({
            cycleId: e.cycleId,
            scope: e.scope,
            members: e.members,
            ...(e.memberLocations ? { memberLocations: e.memberLocations } : {}),
            length: e.members.length,
            ...(e.hasModelEdge ? { hasModelEdge: true, modelEdgeCount: e.modelEdgeCount ?? 0 } : {}),
          })),
          ...(entries.length === 0
            ? await rustCycleScopeNotices(
                handle.graphDb,
                req.pathPattern,
                rustcDriverStatusReconcilerFor(this.deps.rustcDriverPresence, req),
              )
            : {}),
        };
      },
      { cycles: [] },
    );
  }
}

/**
 * The hop count a get_callers / get_callees request asks for (bd tea-rags-mcp-afdpc): 1 by default, an integer
 * 1–{@link CALL_TREE_MAX_DEPTH}; above 1 only for a symbolId target and without `includeAmbiguous`.
 */
export function validateGraphDepthRequest(
  req: (GetCallersRequest | GetCalleesRequest) & { includeAmbiguous?: boolean },
  targetKind: "file" | "symbol",
): number {
  const depth = req.depth ?? 1;
  if (!Number.isInteger(depth) || depth < 1 || depth > CALL_TREE_MAX_DEPTH) {
    throw new InvalidParameterError("depth", `must be an integer from 1 to ${String(CALL_TREE_MAX_DEPTH)}`);
  }
  if (depth > 1 && targetKind === "file") {
    throw new InvalidParameterError("depth", "applies to a symbolId target only; relativePath answers one import hop");
  }
  if (depth > 1 && req.includeAmbiguous) {
    throw new InvalidParameterError("includeAmbiguous", "applies to depth 1 only");
  }
  return depth;
}
