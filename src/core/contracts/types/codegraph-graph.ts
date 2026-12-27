/**
 * Codegraph graph value types — the persisted graph itself, independent of the
 * client that reads or writes it: the file node, its outgoing file / method /
 * inheritance edges, the edge-provenance vocabulary (`MethodEdgeKind`), the
 * whole-graph file dependency snapshot the boundary diagnostics read, the SCC
 * scope and cycle rows, the per-symbol signal triple, and the two run-level
 * aggregate rows (`EdgeKindCount`, `ResolveRunStatsRow`).
 *
 * Kept apart from `codegraph-storage.ts` on purpose: MCP tools and the
 * codegraph provider pass these shapes around constantly without ever naming
 * `GraphDbClient`. Re-exported verbatim by the `codegraph.ts` barrel.
 */

import type { CallerArgObservation, TypeAbstractnessCensus } from "./codegraph-extraction.js";
import type { InheritanceEdgeRow } from "./codegraph-hierarchy.js";
import type { CodegraphPass1FileAggregates } from "./codegraph-pass1.js";
import type { EdgeOrigin, ResidualCallSiteRow, StaticSiteSampleRow } from "./codegraph-residual.js";
import type { FileScopedSymbolRef, RelPath, SymbolId } from "./codegraph-symbols.js";

/**
 * Per-symbol graph metrics read back for chunk-level enrichment: confidence-
 * weighted fanIn/fanOut over method edges + PageRank. The value shape of
 * `getChunkSignalsBulk`'s map (mirrors the three per-symbol getters it batches).
 */
export interface ChunkGraphSignals {
  fanIn: number;
  fanOut: number;
  pageRank: number;
}

/**
 * Per-FILE graph metrics read back for file-level enrichment: direct fanIn /
 * fanOut over import edges plus the depth-bounded reverse-reachability count.
 * The value shape of `getFileMetricsBulk`'s map (mirrors the three per-file
 * getters it batches).
 */
export interface FileGraphMetrics {
  fanIn: number;
  fanOut: number;
  transitiveImpact: number;
}

/**
 * One walked file of the {@link FileDependencyGraph} — a `cg_symbols_files` row.
 */
export interface FileDependencyGraphFile {
  relPath: RelPath;
  language: string;
  /**
   * `cg_symbols` rows defined in this file. 0 means the walk found no symbol
   * definition — a re-export barrel, a data-only module.
   */
  symbolCount: number;
  /**
   * The file's type-abstractness census (bd tea-rags-mcp-r8hme.8). Absent when
   * the row predates the census or the language has none.
   */
  typeAbstractness?: TypeAbstractnessCensus;
  /**
   * The distinct ENCLOSING scopes of the file's symbols, fully qualified — each
   * `cg_symbols` row's whole `scope` stack, spelled as the symbol id spells it
   * (`Billing::Invoice` for a Ruby `Billing::Invoice#total`, whether the file
   * writes `class Billing::Invoice` or nests `module Billing; class Invoice`).
   * What the component partition reads a constant namespace off (bd
   * tea-rags-mcp-r8hme.11, r8hme.54). Absent when no symbol of the file has a
   * scope.
   */
  enclosingScopeNames?: string[];
  /**
   * The types this file declares that name an in-project supertype, each with
   * the files declaring every such supertype (bd tea-rags-mcp-r8hme.52.6) —
   * the implementation evidence `abstractionBypass` judges by. Absent when the
   * file declares no type with an in-project supertype.
   */
  typeHeritage?: FileTypeHeritage[];
}

/**
 * One type a file declares and the in-project files declaring each DIRECT
 * supertype it names (bd tea-rags-mcp-r8hme.52.6), read from
 * `cg_type_declarations.supertypes` — re-opening rows included.
 */
export interface FileTypeHeritage {
  /** The declared type's short name — what an importer names it by. */
  typeName: string;
  /**
   * Each written supertype the index resolves, by exact `type_id` or
   * `short_name`, to a declaring project file; a supertype no project file
   * declares (`Error`) is dropped.
   */
  supertypes: { name: string; declaringRelPaths: RelPath[] }[];
}

/**
 * One file → file dependency: a `cg_symbols_edges_file` row, the edge set
 * `codegraph.file.fanIn` / `fanOut` / `instability` are counted over.
 */
export interface FileDependencyEdge extends FileEdgeExportNames {
  sourceRelPath: RelPath;
  targetRelPath: RelPath;
  /**
   * Confidence-weighted sum of the resolved method-call edges from
   * `sourceRelPath` into `targetRelPath` — the weighting `codegraph.chunk.fanIn`
   * uses, so an m-way dynamic fan-out adds ~1, not m. 0 when the dependency
   * carries no resolved call (a constant, a type used as a value, a JSX
   * element, a re-export).
   */
  callWeight: number;
  /**
   * The part of {@link callWeight} whose calls never NAME the member they land
   * on (bd tea-rags-mcp-4vj2u): the call text holds neither the target
   * member's name nor, for a construction, its owner type called directly
   * (`new Owner(…)`, `Owner(…)`). Such a call ran a framework's interface the
   * resolver routed into the target — `Worker.perform_async(id)` landing on
   * `Worker#perform` — so the source knows the target's framework contract,
   * not its logic. Absent when no call crossing the edge is routed.
   */
  frameworkRoutedCallWeight?: number;
  /**
   * The part of {@link callWeight} a residual model resolved (method edges
   * with `origin: "model"`, each weighted by its `p`). Absent when no model
   * call crosses the edge.
   */
  modelCallWeight?: number;
  /**
   * `"model"` on an edge no import produced: a residual model's call alone
   * links the two files. Absent on every edge the walk recorded.
   */
  origin?: "model";
  /**
   * Set when only type-position references (`import type`) link the two files.
   * Absent = a runtime reference exists.
   */
  typeOnly?: true;
  /**
   * The edge row's recorded reference (`cg_symbols_edges_file.import_text`):
   * the FIRST reference the walk saw — a module specifier, or for Ruby the
   * constant as written (`zeitwerk:BaseAdapter::RateLimitError`). One per
   * edge, never the union. Absent / `null` when the walk recorded none.
   */
  importText?: string | null;
}

/**
 * The persisted file dependency graph, whole: every walked file and every file
 * edge — including an edge whose endpoint the walk never extracted, because
 * that edge still counts toward the other endpoint's fan.
 */
export interface FileDependencyGraph {
  files: FileDependencyGraphFile[];
  edges: FileDependencyEdge[];
}

/**
 * A file edge that forwards export names (bd tea-rags-mcp-lnor0): the
 * projection of {@link FileDependencyEdge} naming's re-export twin suppression
 * reads, without pulling the whole graph.
 */
export interface FileReexportEdge {
  sourceRelPath: RelPath;
  targetRelPath: RelPath;
  reexportedExportNames: string[];
}

/**
 * The role one FILE carries in the dependency-norms model (bd
 * tea-rags-mcp-rpx0v): its primary type's role. `strong: false` marks a
 * project-suffix assignment — naming's entry gate treats suffix evidence as
 * confirming, never asserting, so edges touching a weak file are excluded
 * from norm judgement instead of misfitting on it.
 */
export interface DependencyNormFileRole {
  role: string;
  strong: boolean;
  /**
   * Why a role is weak beyond suffix evidence (bd tea-rags-mcp-xb669.6):
   * `ioShape` — the primary type only shapes the I/O of the function the file
   * is named for (`UseXParams` in `useX.ts`, `XProps` in `X.tsx`). Absent on
   * strong roles and on plain project-suffix roles.
   */
  weakReason?: "ioShape";
  /**
   * Why a STRONG head-noun role is read where the role does not live (bd
   * tea-rags-mcp-4vj2u): `outsideRoleHome` — the file sits beneath none of the
   * role's conventional directories (`app/lib/billing/fee_helper.rb` while
   * the helpers live in `app/helpers`); `callShape` — the file is called on
   * the type itself while its role's home carriers are called on instances
   * (a `class << self` utility among view-helper mixins), or the reverse.
   * The role still counts as ledger precedent; an edge touching it is never
   * judged. Absent on a role read at its home.
   */
  displaced?: "outsideRoleHome" | "callShape";
}

/**
 * One resolved method edge into a member whose name or declaration marks it
 * non-public — declared `private` / `protected`, or named with a leading
 * underscore (bd tea-rags-mcp-r8hme.1). Which of those is a convention-privacy
 * leak is the boundary diagnostics' call; this is only the candidate set.
 */
export interface NonPublicMemberEdge {
  sourceRelPath: RelPath;
  sourceSymbolId: SymbolId;
  targetRelPath: RelPath;
  targetSymbolId: SymbolId;
  targetShortName: string;
  /** `cg_symbols.visibility` of the target; `null` when the walker records none. */
  targetVisibility: string | null;
  /** `cg_symbols_files.language` of the target's declaring file. */
  targetLanguage: string;
  /** The call as written (`callText`) — for a Ruby `send(:x)` unwrap, the `send` call itself. */
  callExpression: string;
  /** `"model"` on an edge a residual-resolution verdict produced; absent on a static edge. */
  origin?: EdgeOrigin;
  /** Provider id of a model edge. */
  model?: string;
  /** Provider probability of a model edge. */
  p?: number;
}

/**
 * One file edge as the per-file import reads return it: the
 * {@link FileDependencyEdge} plus the import text the walker recorded
 * (`null` for a legacy row that carries none).
 */
export interface FileImportEdge extends FileDependencyEdge {
  importText: string | null;
}

/**
 * One file's import edges in one direction (bd tea-rags-mcp-gfvr8) — the
 * files importing it, or the files it imports. `fileKnown` says whether the
 * walk extracted the file (`cg_symbols_files`), so an empty `edges` on a known
 * file ("nothing imports it") stays distinguishable from a path the graph has
 * never seen. An unwalked file can still carry edges: an import of a file the
 * walk skipped is a real row that counts toward its source's fanOut.
 */
export interface FileImportLookup {
  fileKnown: boolean;
  edges: FileImportEdge[];
}

export type CycleScope = "file" | "method";

export interface CycleEntry {
  /** Numeric id assigned at recompute time; stable within a single recompute, NOT across recomputes. */
  cycleId: number;
  scope: CycleScope;
  /**
   * Members in walk order (the order returned by Tarjan's pop sequence): a
   * relPath per member in the file scope, a bare symbolId in the method scope.
   */
  members: string[];
  /**
   * Method scope only — each member's symbolId with the file that declares it,
   * index-aligned with `members` (bd tea-rags-mcp-4g9ga). A symbolId is unique
   * per FILE, so the bare `members` entry cannot tell two namesakes apart; this
   * is the member's identity. `relativePath` is `""` only for a row carried over
   * by migration 028 and not yet recomputed.
   */
  memberLocations?: CycleMemberLocation[];
  /** True when a member-to-member hop is supported only by residual-model edges; absent = every hop static. */
  hasModelEdge?: boolean;
  /** Count of those model-only hops; present with `hasModelEdge`. */
  modelEdgeCount?: number;
}

/** One method-scope cycle member, addressed by `(relativePath, symbolId)`. */
export interface CycleMemberLocation {
  symbolId: SymbolId;
  relativePath: RelPath;
}

export interface GraphFileNode {
  relPath: RelPath;
  language: string;
  /**
   * SHA256 of the file's contents at extraction time, taken from the ingest
   * snapshot (no extra read). Lets a later run tell a graph row that is merely
   * PRESENT from one that is CURRENT, which is what the repair check diffs
   * against (bd tea-rags-mcp-6goqa). Undefined when the caller has no hash
   * (direct/test writes); that persists as NULL and makes the file re-extract.
   */
  contentHash?: string;
  /**
   * The walker's type-abstractness census (bd tea-rags-mcp-r8hme.8). Undefined
   * persists as NULL — not measured, never "no types".
   */
  typeAbstractness?: TypeAbstractnessCensus;
}

/**
 * Provenance of a method-call edge (bd tea-rags-mcp-2jet).
 *
 * - `exact`     — receiver/ancestor method pinned directly (the baseline).
 * - `cone`      — bounded CHA devirtualization: a polymorphic call fanned out
 *                 to overriding subtypes (|cone| ≤ K). Each cone edge carries
 *                 `confidence = 1/N` so N candidate targets share unit weight.
 * - `poly-base` — hub fan-out capped: one edge to the base declaration, full
 *                 subtype expansion deferred to query-time `getSubtypes`.
 * - `dynamic`   — dynamic-receiver short-name fan-out (bd tea-rags-mcp-wbj3): a
 *                 receiver with no static type (`arr.map`, `obj[k].call`) that
 *                 would otherwise drop is resolved by short-name lookup with a
 *                 confidence discount (`< 1`). Distinguishable from `cone` (which
 *                 has a static base type) so ranking can discount name-only edges.
 * - `registry`  — registry-literal dispatch fan-out (bd tea-rags-mcp-pq02v): a
 *                 `CONST[key].new.m` site whose `CONST` is a frozen hash/array of
 *                 value-classes. The candidate set is STATICALLY COMPLETE (every
 *                 value class is known from the literal) but the runtime key picks
 *                 one — distinct from `cone` (CHA descendants, possibly partial
 *                 across compilation units) and from `dynamic` (no type evidence).
 *                 `confidence = 1/N` over the N value classes; a static literal key
 *                 narrows to one entry and is emitted as `exact`/1.0 instead.
 */
export type MethodEdgeKind = "exact" | "cone" | "poly-base" | "dynamic" | "registry";

/**
 * One row of the method-edge `edge_kind` count distribution (precision-confidence
 * signal), split by origin: a model edge is stored as `exact` yet is
 * probabilistic, so it is never counted with the static ones.
 */
export interface EdgeKindCount {
  edgeKind: MethodEdgeKind;
  origin: EdgeOrigin;
  count: number;
}

/**
 * One row of the per-receiver-kind resolve breakdown (bd tea-rags-mcp-j431),
 * persisted to `cg_run_stats` (overwritten each enrichment run) so the
 * daemon-readable proxy can surface it — worker stderr is not captured by the
 * MCP host. `receiverKind` mirrors the `ReceiverKind` union the provider emits.
 */
export interface ResolveRunStatsRow {
  /**
   * tea-rags-mcp-cnqrg — the code language of the call-sites this row tallies
   * (`extraction.language`: `typescript`, `ruby`, `python`, …). The persisted
   * grain is per-(language, receiverKind) so `get_index_status` can break
   * `resolveSuccessRate` down per language to locate the resolver gap. Defaults
   * to `""` for pre-cnqrg rows / direct-mode runs without a language.
   */
  language: string;
  receiverKind: string;
  attempted: number;
  resolved: number;
  /**
   * tea-rags-mcp-ykj7 — of the `attempted − resolved` misses in this bucket, how
   * many the resolver classified as external-library / runtime targets
   * (`Math.max`, `fs.readFile`, `Net::HTTP.get`). Excluded from the
   * resolveSuccessRate denominator so the rate measures PROJECT-INTERNAL
   * resolver capability. Defaults to 0 for pre-ykj7 rows / languages without an
   * external classifier.
   */
  externalSkipped: number;
  /**
   * bd cai0 — of the `attempted − resolved` misses in this bucket, how many were
   * statically UNDETERMINABLE (dynamic `send(var)`), not resolver failures. Like
   * `externalSkipped`, excluded from the resolveSuccessRate denominator. Defaults
   * to 0 for pre-cai0 rows / languages without dynamic-send tagging.
   */
  unresolvable: number;
  /**
   * Of the `attempted − resolved` misses in this bucket, how many have NO
   * in-project definition for their member short-name (gem/core/runtime-
   * generated/dynamic targets). Excluded from the inProjectEdgeRecall
   * denominator so recall measures graph completeness over calls that COULD
   * resolve to a project symbol. Defaults to 0 for rows persisted before the
   * column was added (the recall then collapses to raw capability).
   */
  noInProjectDef?: number;
  /**
   * bd tea-rags-mcp-83cl7 — of the `attempted − resolved` misses in this bucket,
   * how many are CORE HOMONYMS: a core/runtime member (`each`, `to_s`, `first`)
   * on an UNTYPED receiver, whose in-project def of the same short name is a
   * coincidence. Excluded from the inProjectEdgeRecall denominator alongside
   * `noInProjectDef`. Defaults to 0 for rows persisted before the column was
   * added (recall then reads its pre-83cl7 value).
   */
  coreAmbiguous?: number;
  /**
   * bd tea-rags-mcp-znxg8 — of the RESOLVED calls in this bucket, how many
   * landed on a shared self-dispatch entry node: a target that is a
   * `selfDispatchTemplates` key or a `selfInstantiatingClassMethods` member.
   *
   * This is the one counter here that does NOT describe a miss. Every call it
   * counts resolved, and that is the point: an entry call `Const.call` whose
   * edge stops at `KindOfService.call` instead of `Const#perform` is a WRONG
   * answer that every rate on this row reads as a right one. The field report
   * that opened znxg8 found 200 of 200 sampled caller edges of one such node
   * degraded while `inProjectEdgeRecall` read 1.0 — the number could not fall,
   * because nothing was missing.
   *
   * It therefore enters NO rate denominator. It is an invariant: a healthy run
   * sits near zero, because a concrete constant receiver narrows the abstract
   * hook to exactly one target by construction. A jump means the narrowing
   * stopped happening — the shape the pass-1 registry hole produced on every
   * incremental run before the aggregates were persisted.
   *
   * Counts CALL SITES, not edges: a fan-out that lands on a template once is
   * one degraded call. Defaults to 0 for rows persisted before the column was
   * added, and stays 0 for languages with no self-dispatch registry.
   */
  unnarrowedTemplate?: number;
  /**
   * bd tea-rags-mcp-2m83f.43 — residual sites whose receiver's constraint set
   * (every member called on it in the method, inheritance counted) settled them
   * to one target, emitted as a static edge. A subset of `resolved`. Defaults to
   * 0 for rows persisted before migration 057.
   */
  narrowed?: number;
  /**
   * bd tea-rags-mcp-2m83f.43 — residual sites whose constraint set intersected
   * to no project class; they keep the single-member menu. Diagnostic only, in
   * no rate. Defaults to 0 before migration 057.
   */
  narrowEmpty?: number;
  /**
   * bd tea-rags-mcp-2m83f.49 — call sites resolved on a receiver rooted at a
   * parameter only its callers typed (2m83f.44). A subset of `resolved`, in no
   * rate. Defaults to 0 before migration 060.
   */
  paramTyped?: number;
  /**
   * bd tea-rags-mcp-2m83f.55 — residual sites whose callee is a schema column
   * accessor on every class their receiver narrowed to (or a model column read
   * the language excluded). A subset of `noInProjectDef`: a column has no
   * in-project definition. Defaults to 0 before migration 064.
   */
  schemaAttribute?: number;
  /**
   * bd tea-rags-mcp-f2jsb / j0pki — of the `attempted − resolved` misses in
   * this bucket, how many the dispatch kernel judged over-cap AMBIGUOUS
   * (survivors > corpus-adaptive fan-out cap) and recorded as an aggregate
   * instead of m edges. Its own bucket: NOT a genuine miss, NOT external.
   * Strict recall keeps it in the denominator; coveredRecall counts it as
   * coverage. Defaults to 0 for rows persisted before the column was added.
   */
  ambiguousFanout?: number;
}

/**
 * One receiver kind's tally for ONE caller file (bd tea-rags-mcp-xpmwg) — the
 * `ResolveRunStatsRow` counters without the language, which the owning
 * {@link FileResolveStatsEntry} carries once for the whole file.
 */
export type FileResolveStatsRow = Omit<ResolveRunStatsRow, "language">;

/**
 * Everything one run resolved in one file, persisted to
 * `cg_file_resolve_stats`. `rows` holds only the kinds the file tallied a call
 * site under, so a file with no call site at all carries an EMPTY list — and
 * writing it still clears whatever that file persisted before.
 */
export interface FileResolveStatsEntry {
  relPath: RelPath;
  language: string;
  rows: FileResolveStatsRow[];
}

/**
 * One run's per-file resolve write. `files` names every file the run resolved,
 * one entry each; each entry's rows replace that file's persisted rows and no
 * other file's.
 *
 * `completeLanguages` lists the languages whose WHOLE extractable corpus this
 * run resolved (a full index, a `--force-enrichments codegraph` recompute).
 * Recording them is what switches their read from the legacy `cg_run_stats`
 * measurement to the per-file aggregate — so an incremental run must leave it
 * empty.
 */
export interface FileResolveStatsWrite {
  files: FileResolveStatsEntry[];
  completeLanguages: string[];
}

/**
 * The names a file edge takes from, and forwards out of, its target's export
 * surface (bd tea-rags-mcp-r8hme.2) — the union over every import statement the
 * edge stands for. Each list is absent when no statement recorded one, so
 * "not recorded" never reads as "names nothing".
 */
export interface FileEdgeExportNames {
  /** {@link ImportRef.importedExportNames}, unioned per edge. */
  importedExportNames?: string[];
  /** {@link ImportRef.reexportedExportNames}, unioned per edge. */
  reexportedExportNames?: string[];
  /**
   * {@link ImportRef.reexportedExportBindings}, unioned per edge
   * (`unionReexportBindings`) — present only when some statement renames.
   */
  reexportedExportBindings?: Record<string, string>;
}

export interface GraphEdges {
  fileEdges: ({ targetRelPath: RelPath; importText: string | null } & FileEdgeExportNames)[];
  /**
   * Files this file depends on ONLY through type-only imports
   * ({@link FileExtraction.typeOnlyImports}, bd tea-rags-mcp-r8hme.12),
   * persisted to `cg_symbols_edges_file_type_only` AND — since bd
   * tea-rags-mcp-89k7k.31 — mirrored into {@link GraphEdges.fileEdges}, so a
   * type-only dependency is a first-class file-graph edge reading callWeight 0
   * (no method edge can sit behind it): fanIn / fanOut / instability / cycles /
   * PageRank measure compile-time dependencies too, and the co-change reader
   * keeps its dedicated table. A target a runtime import also reaches is not
   * repeated here. Absent when there is none.
   */
  typeOnlyFileEdges?: { targetRelPath: RelPath; importText: string | null }[];
  methodEdges: {
    sourceSymbolId: SymbolId;
    targetSymbolId: SymbolId | null;
    targetRelPath: RelPath;
    callExpression: string;
    /** Edge provenance (bd 2jet). Omitted ⇒ persisted as `exact`. */
    edgeKind?: MethodEdgeKind;
    /** CHA fan-out dampening in (0,1]. Omitted ⇒ persisted as `1.0`. */
    confidence?: number;
  }[];
  /** Resolved inheritance edges for this file's source classes
   *  (bd tea-rags-mcp-f10y). Persisted to cg_symbols_inheritance via upsertFile;
   *  source_rel_path is taken from the accompanying GraphFileNode. */
  inheritance?: InheritanceEdgeRow[];
  /** Over-cap ambiguous dispatch fan-outs for this file's call sites
   *  (bd tea-rags-mcp-f2jsb / j0pki). One aggregate record per suppressed
   *  fan-out — persisted to cg_ambiguous_fanout via upsertFile (per-file
   *  DELETE+INSERT lifecycle, source_rel_path from the accompanying
   *  GraphFileNode) INSTEAD of m noise edges. Present only when non-empty,
   *  mirroring `inheritance`. */
  ambiguousFanouts?: {
    sourceSymbolId: SymbolId;
    callExpression: string;
    member: string;
    candidateCount: number;
  }[];
  /**
   * Call sites this file's resolve left without a confident static edge — an
   * over-cap fan-out or an untyped receiver (codegraph residual resolution).
   * Persisted to `cg_residual_call_sites` by the per-file reconciliation.
   */
  residualCallSites?: ResidualCallSiteRow[];
  /** This file's share of the static site sample (`cg_static_site_sample`), on the same reconciliation. */
  staticSiteSample?: StaticSiteSampleRow[];
  /**
   * This file's pass-1 aggregate slice (bd tea-rags-mcp-znxg8), persisted to
   * `cg_pass1_aggregates` on the same per-file reconciliation as the rows above
   * so a LATER run that does not re-walk the file can still absorb its ancestry
   * and self-dispatch facts. Rides on `GraphEdges` rather than on a write seam
   * of its own precisely to inherit that lifecycle: the row is replaced when the
   * file is re-walked and deleted when the file is, with no second bookkeeping
   * path that could drift out of step with the edges.
   *
   * Present only when the file HAS such facts, mirroring `inheritance` — a file
   * declaring no class and no self-dispatching method writes no row.
   */
  pass1Aggregates?: CodegraphPass1FileAggregates;
  /**
   * Every hierarchy type whose DESCENDANT set this file's call resolution read,
   * with the answer it got (bd tea-rags-mcp-7t2ee) — persisted to
   * `cg_hierarchy_dependencies` on the same per-file reconciliation as the
   * edges. A later run re-resolves this file, unchanged or not, when one of
   * these answers moved, which is what keeps an incremental run's CHA cones
   * equal to a full run's. Present only when non-empty.
   */
  hierarchyDependencies?: HierarchyDescendantDependency[];
  /**
   * The call sites of this file whose callee is one exact static edge, with
   * their argument types (bd tea-rags-mcp-2m83f.49) — persisted to
   * `cg_caller_param_observations` on the same per-file reconciliation as the
   * edges, so a later run that does not walk this file still folds what it
   * passes into its callees' parameter types. Present only when non-empty.
   */
  callerParamObservations?: CallerArgObservation[];
}

/**
 * One `getDescendants(typeName)` answer a file's resolution depended on (bd
 * tea-rags-mcp-7t2ee): the TRANSITIVE descendant names, every inheritance kind
 * (declared and `structural`), sorted and deduplicated — so it compares as a
 * value, whatever traversal options the asking strategy passed.
 */
export interface HierarchyDescendantDependency {
  typeName: string;
  descendantNames: string[];
}

/** A persisted {@link HierarchyDescendantDependency}, with the file that holds it and that file's language. */
export interface PersistedHierarchyDescendantDependency extends HierarchyDescendantDependency {
  sourceRelPath: RelPath;
  language: string;
}

export interface CallerEdge {
  sourceSymbolId: SymbolId;
  sourceRelPath: RelPath;
  callExpression: string;
  /** Edge kind from `cg_symbols_edges_method.edge_kind` (xlnub Task 5). */
  edgeKind?: MethodEdgeKind;
  /** Dispatch confidence in (0,1] from `cg_symbols_edges_method.confidence` (xlnub Task 5). */
  confidence?: number;
  /** `"model"` on an edge a residual-resolution verdict produced; absent on a static edge. */
  origin?: EdgeOrigin;
  /** Provider id of a model edge. */
  model?: string;
  /** Provider probability of a model edge. */
  p?: number;
}

/**
 * One `cg_ambiguous_fanout` aggregate row surfaced by
 * `getAmbiguousCallersByMember` (bd tea-rags-mcp-f2jsb A4): an over-cap
 * dispatch site whose member matches the queried target. The call MAY reach
 * the target among `candidateCount` candidates — it is NOT a materialized
 * edge (`CallerEdge`), so no edgeKind/confidence provenance applies.
 */
export interface AmbiguousCallerSite {
  sourceSymbolId: SymbolId;
  sourceRelPath: RelPath;
  callExpression: string;
  /** Size of the suppressed candidate set the target plausibly belongs to. */
  candidateCount: number;
}

export interface CalleeEdge {
  targetSymbolId: SymbolId | null;
  targetRelPath: RelPath;
  callExpression: string;
  /** Edge kind from `cg_symbols_edges_method.edge_kind` (xlnub Task 5). */
  edgeKind?: MethodEdgeKind;
  /** Dispatch confidence in (0,1] from `cg_symbols_edges_method.confidence` (xlnub Task 5). */
  confidence?: number;
  /** `"model"` on an edge a residual-resolution verdict produced; absent on a static edge. */
  origin?: EdgeOrigin;
  /** Provider id of a model edge. */
  model?: string;
  /** Provider probability of a model edge. */
  p?: number;
}

/**
 * One hop of the file-scoped adjacency `trace_path` walks (bd tea-rags-mcp-2m83f.40).
 * Call sites collapse to one hop per (source, target): a hop any static site
 * supports is static (no provenance); a hop only model sites support carries
 * the strongest model verdict (highest `p`).
 */
export interface ScopedCalleeTarget extends FileScopedSymbolRef {
  /** `"model"` when only residual-resolution verdicts support the hop; absent on a static hop. */
  origin?: EdgeOrigin;
  /** Provider id of the strongest model verdict on the hop. */
  model?: string;
  /** Highest provider probability among the hop's model sites. */
  p?: number;
}

/** Minimal chunk preview returned by graph MCP tools (`get_callers`,
 *  `get_callees`) alongside each edge so callers can display the source
 *  line of the call site without a follow-up `find_symbol` round-trip. */
export interface GraphChunkPreview {
  symbolId: SymbolId;
  relPath: RelPath;
  startLine: number;
  endLine: number;
  preview: string;
}
