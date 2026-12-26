/**
 * The per-family contract of the diff-scoped detector judgement layer (bd
 * tea-rags-mcp-89k7k.1.19.10): every family `DiffDetectorRun#run` reports is a
 * `DiffFamilyDetector` that judges ONE shared `DiffFamilyDetectorContext` and
 * answers its findings plus its status row. The run builds the context once
 * (the diff-added subtraction, `heldBeforeChange`); a family never re-derives
 * it.
 *
 * The ports below are what the families read — the run's deps hand them over
 * unchanged. They live here, not beside the run, so the families never import
 * back into the run's module (an `api <-> diff-families` cycle); the run
 * re-exports them for its consumers. The silence and masking contracts that
 * govern every port are the run's module docblock.
 */

import type { CochangeSignificanceSummary } from "../../../../contracts/types/architecture-report.js";
import type { BoundaryEdge, BoundaryPolicyRead } from "../../../../contracts/types/boundary-policy.js";
import type {
  DiffDetectorFamily,
  DiffDetectorFinding,
  DiffDetectorStatus,
} from "../../../../contracts/types/diff-detector-finding.js";
import type {
  FacadeLeakEdgeVerdict,
  HubLikeDependencyReading,
  LayeringReading,
  ReviewEdgeOverlay,
} from "../../../../domains/trajectory/codegraph/symbols/index.js";
import type {
  SilentCouplingExclusionCounts,
  SilentCouplingViolation,
  SplitMergeVerdicts,
} from "../../../../domains/trajectory/codegraph/temporal/index.js";

/**
 * The indexed graph a detector may traverse, with the diff's own files
 * already meaningless here as traversal sources (see the masking contract
 * above) — and the TWO deliberate changed-source reads that contract names:
 * leakingAbstraction's facade evidence and the diff-added subtraction's
 * indexed pairs. Absent from the run's deps, every indexed-graph predicate
 * reads as "no evidence": the subtraction judges every overlay pair as
 * diff-added (never zero), the facade evidence finds nothing, the cycle BFS
 * walks the re-read files' overlay edges alone, and the reverse-edge check
 * cannot suppress.
 */
export interface DiffDetectorGraphReader {
  /** Outgoing file edges of one relPath from the INDEXED graph (excluding type-only). */
  edgesFrom: (relPath: string) => readonly { source: string; target: string }[];
  /** Incoming file edges — cycles and coupling need the reverse direction. */
  edgesTo: (relPath: string) => readonly { source: string; target: string }[];
}

/**
 * The diff BASE's import edges of the changed sources (bd
 * tea-rags-mcp-89k7k.1.16) — what "held before the change" means. An edge is
 * diff-added iff it is absent at the base and present in the tree; the indexed
 * graph cannot answer that once the index sits anywhere but the base (an index
 * that caught up to a commit inside the diff range already holds the diff's own
 * edges; one older than the base lacks edges the base held).
 */
export interface DiffDetectorBaseEdgeReader {
  /**
   * The targets `relPath` imported at the diff base: an empty set when the
   * file is absent there or imports nothing; `undefined` when the base is
   * unknown for this file — the indexed graph then decides, as before.
   */
  targetsAtBase: (relPath: string) => ReadonlySet<string> | undefined;
  /**
   * The names `relPath` exposed through re-exports at the diff base, off its
   * base blob's walk — the same extraction the tree read runs, before any
   * resolution, so a name forwarded from a file the change deleted is still
   * here (bd tea-rags-mcp-2plk2). Empty when the file is absent there or
   * re-exports nothing; `undefined` when the base is unknown for this file.
   */
  reexportSurfaceAtBase: (relPath: string) => ReadonlySet<string> | undefined;
}

/** Component/facade facts the whole-repo report already derived — consumed, never recomputed. */
export interface DiffDetectorCatalog {
  componentOf: (relPath: string) =>
    | {
        name: string;
        instability: number;
        distanceFromMainSequence: number;
        /** Ca + Ce of the component — what the small-N guard below reads. */
        connectionCount: number;
        /**
         * Ca: distinct files outside the component with an edge into it (bd
         * tea-rags-mcp-89k7k.19) — the report's own component fact, served
         * when the wiring holds it. Absent, mainSequence falls back to the
         * documented +1-per-newly-efferent-file step; a missing fact is never read as "no
         * afferent edges".
         */
        afferentCount?: number;
        /** Ce: distinct files inside the component with an edge out — see {@link afferentCount}. */
        efferentCount?: number;
        /**
         * The component holds a module facade nothing in the project imports
         * (the report's own `ArchitectureComponent.entryFacade`, bd
         * tea-rags-mcp-r8hme.52.4) — the measured composition root / entry
         * surface the SDP and mainSequence findings annotate. Absent otherwise.
         */
        entryFacade?: true;
        /**
         * The component is its parent's surface (the report's own
         * `ArchitectureComponent.parentSurface`, bd tea-rags-mcp-r8hme.52.17).
         * Absent otherwise.
         */
        parentSurface?: true;
      }
    | undefined;
  /**
   * The file is a composition table by the report's own measurement
   * (`ComponentGraph.compositionTables`, bd tea-rags-mcp-r8hme.52.17).
   * Optional: absent, no stableDependencies finding carries the flag.
   */
  isCompositionTable?: (relPath: string) => boolean;
  /** The files the report's partition assigns to the component; empty for an unknown name. */
  filesOf: (componentName: string) => readonly string[];
  /**
   * The facade of a MEASURED module component, whatever its adoption status
   * (undefined = a directory component, which has no facade). Not an adoption
   * verdict — {@link facadeLeakOf} is.
   */
  facadeOf: (componentName: string) => string | undefined;
  /**
   * The whole-repo report's facade-leak rule over one file edge (bd
   * tea-rags-mcp-hv38q): the module `source → target` leaks past — innermost
   * ACTIVE (adopted) module, intra-parent consumers and de-facto surfaces
   * spared, exactly as `detectLeakingAbstractions` lists violations — or
   * undefined. Optional: absent, leakingAbstraction judges by pre-existing
   * facade usage alone.
   */
  facadeLeakOf?: (source: string, target: string) => FacadeLeakEdgeVerdict | undefined;
  /** Instability judged markedly greater — the report's own band comparison as a predicate. */
  isMarkedlyLessStable: (leanOn: number, leanedOn: number) => boolean;
  /**
   * Whether the file belongs to the measured layering foundation (bd
   * tea-rags-mcp-89k7k.35.11) — the components the whole-repo layering
   * reports as its foundation (`measureLayeringFoundationComponents`: abstractness
   * 1 at L0). The diff run's `foundationTerminal` reads THIS, so both
   * pipelines name the same foundation; a file outside the graph is false.
   */
  isLayeringFoundation: (relPath: string) => boolean;
}

/**
 * The production silent-coupling verdict (bd tea-rags-mcp-89k7k.1.10): the
 * whole-repo detector's OUTPUT over the SAME co-change snapshot the report
 * judges — violations already past every gate (endpoint-class exclusions,
 * Wilson-strength cut, shared-neighbour explanation, linkage union), plus the
 * detector's own exclusion counters. The diff-scoped family CONSUMES this
 * verdict and intersects it with the diff; it never re-judges raw co-change
 * pairs, so the two paths cannot drift (one fact, one place).
 */
export interface DiffDetectorSilentCouplingFacts {
  /** Strong, unlinked, unexplained pairs — the production violation list. */
  violations: readonly Pick<
    SilentCouplingViolation,
    "relPathA" | "relPathB" | "support" | "strength" | "expectedSupport"
  >[];
  /** Pairs read but not judged, by the production taxonomy — verbatim. */
  excluded: SilentCouplingExclusionCounts;
  /** The pair admission gate's account (bd tea-rags-mcp-89k7k.1.14); absent on the lift fallback. */
  cochangeSignificance?: CochangeSignificanceSummary;
}

/**
 * The facade-contract facts (bd tea-rags-mcp-89k7k.1.6): which files ARE a
 * measured module's facade, and which indexed consumers outside that module
 * still import which names — the pre-diff DEMAND on a facade's export surface.
 * The supply side is the overlay's own (`reexportedExportNames` the tree read
 * recorded), so this port never reads the working tree. Absent port = the
 * family answers built:false, never a zero verdict.
 */
export interface DiffDetectorContractReader {
  /** The measured component whose facade this file is; undefined = not a facade. */
  facadeComponentOf: (relPath: string) => string | undefined;
  /** Distinct indexed consumers OUTSIDE the facade's component, imported names when recorded. */
  indexedConsumersOf: (facade: string) => readonly { source: string; importedNames?: string[] }[];
  /**
   * The facade's INDEXED re-export surface — the names its persisted edges
   * forward; undefined when none were recorded. A name is dropped only when
   * it leaves THIS surface: demand alone cannot tell a removed re-export from
   * one the walker never records (type-only `export type { X } from`), which
   * a consumer's inline `import { type X }` still names.
   */
  indexedSurfaceOf: (facade: string) => readonly string[] | undefined;
}

/**
 * The export table a remedy reads (bd tea-rags-mcp-89k7k.1.19.5): the
 * re-export surface is the facade-contract port's own `indexedSurfaceOf` — one
 * reading, never a second — plus where a name is DECLARED.
 */
export interface ExportTableReader extends Pick<DiffDetectorContractReader, "indexedSurfaceOf"> {
  /** Every file declaring `name`; undefined = the language keeps no export table. */
  declarersOf: (name: string) => readonly string[] | undefined;
}

/**
 * One hypothetical change to the diff's edge set: an existing import pointed
 * elsewhere, and/or names added to a facade's re-export surface.
 */
export interface DiffEdgeEdit {
  replace?: { source: string; from: string; to: string };
  addExport?: { facadeRelPath: string; names: string[] };
}

/**
 * The what-if seam: re-runs the diff judgement over the overlay with the
 * edits applied. Knows nothing of remedies — any caller asking "what would
 * the run say if" uses it (bd tea-rags-mcp-89k7k.1.7, r8hme.21).
 */
export type DiffRejudge = (edits: readonly DiffEdgeEdit[]) => { readonly findings: readonly DiffDetectorFinding[] };

/**
 * The phase-1 split/merge verdict facts (bd tea-rags-mcp-c3v6o, A5): the
 * verdicts `computeSplitMergeVerdicts` already drew over the diff's components
 * — this layer JUDGES THE DIFF against them, it never re-draws thresholds or
 * re-clusters. Absent port = the family answers built:false, never a zero
 * verdict. The type crosses the api/ → domains edge as a type-only import,
 * the edge api/internal already holds for the report's split/merge summary.
 */
export interface DiffDetectorSplitMergeReader {
  /** The phase-1 verdicts, precomputed by the wiring for the diff's components. */
  verdicts: SplitMergeVerdicts;
  /** The partition the verdicts were computed over — the same map the catalog's componentOf answers. */
  componentOf: (relPath: string) => string | undefined;
}

/** What the declaredBoundaries family judges the change by (bd tea-rags-mcp-r8hme.55.11). */
export interface DiffDetectorBoundaryReading {
  /** The declaration of the tree under review, whatever the diff did to it. */
  read: BoundaryPolicyRead;
  /** Generated linter files whose bytes differ from what the declaration renders; empty unless it is declared. */
  staleGeneratedFiles: readonly string[];
  /** Why the generated files could not be checked; absent when they were, or when another review checks them. */
  generatedFilesCheckFailure?: string;
  /**
   * What the edge was before the change, at the paths and with the import kind
   * of that time: the same edge, else the edge of every import that was already
   * there and now reaches this target. Empty when the change added the import.
   */
  edgesBeforeChange: (edge: OverlayEdge) => readonly BoundaryEdge[];
  /**
   * For an edge that was not there before, the lost edges it may be the rewrite
   * of, at the paths of that time: its target is a created file in front of the
   * moved one they reached. Each old edge accounts for one new edge at most.
   */
  edgesRewrittenAs: (edge: OverlayEdge) => readonly BoundaryEdge[];
  /** Files the whole-repo report's graph leaves out (tooling, tests, test support), which it never judges. */
  isNonProduction: (relPath: string) => boolean;
}

/**
 * The change to judge: the files the diff touches, as the scope reader (F0)
 * read them — the whole change, uncapped (bd tea-rags-mcp-89k7k.1.8).
 */
export interface DiffDetectorScope {
  /** The scanned changed files — the sources every family judges. */
  changedFiles: readonly string[];
  /**
   * Every path the change touches, deletions included (bd
   * tea-rags-mcp-lxbrr) — what "the diff also changes it" is asked of
   * (silentCoupling's partner, facadeContract's consumer). Absent =
   * `changedFiles` is the whole change.
   */
  touchedFiles?: ReadonlySet<string>;
}

/** One overlay edge the diff adds, as every per-edge detector judges it. */
export interface OverlayEdge {
  readonly source: string;
  readonly target: string;
}

/** Which evidence held an edge before the change — the parenthetical a `preExisting` detail cites. */
export type HeldBeforeChangeEvidence = "base" | "index";

/**
 * Everything a family judges, built once per run by `DiffDetectorRun#run`.
 * Optional ports keep their absence: a family answers silence (or
 * built:false) on an undefined port, never a zero verdict.
 */
export interface DiffFamilyDetectorContext {
  scope: DiffDetectorScope;
  overlay: ReviewEdgeOverlay;
  /** The overlay's unique (source, target) pairs of the changed files — the edge AS READ. */
  overlayEdges: readonly OverlayEdge[];
  /** Diff-added edges only (the 89k7k.14 subtraction), computed once. */
  addedEdges: readonly OverlayEdge[];
  /**
   * The diff-added edges that are component DEPENDENCIES: `addedEdges` minus
   * facade aggregation — a module facade re-exporting a descendant module's
   * facade, judged on the overlay's own export names by the whole-repo
   * component graph's predicate (`isFacadeAggregationEdge`, bd
   * tea-rags-mcp-e1bf2). The families weighing a component dependency
   * (stableDependencies, mainSequence, layeringBackEdge, hubLike) read THIS,
   * so neither pipeline judges an edge the other drops.
   */
  addedDependencyEdges: readonly OverlayEdge[];
  /**
   * Presence in the change (bd tea-rags-mcp-lxbrr): `scope.touchedFiles`, else
   * the changed files — never the capped set alone.
   */
  inChange: ReadonlySet<string>;
  graph: DiffDetectorGraphReader | undefined;
  /**
   * The diff base's edges of the changed sources — read directly only by the
   * pair families' `preExisting` (bd tea-rags-mcp-89k7k.1.19.2); per-edge
   * evidence goes through `heldBeforeChange`.
   */
  baseEdges: DiffDetectorBaseEdgeReader | undefined;
  catalog: DiffDetectorCatalog;
  /** Which evidence held the pair before the change; undefined = the diff adds it. */
  heldBeforeChange: (edge: OverlayEdge) => HeldBeforeChangeEvidence | undefined;
  silentCouplingFacts: DiffDetectorSilentCouplingFacts | undefined;
  contract: DiffDetectorContractReader | undefined;
  splitMerge: DiffDetectorSplitMergeReader | undefined;
  /**
   * The whole-repo inferred layering over the report's component partition
   * (bd tea-rags-mcp-89k7k.1.19.3) — the SAME component names the catalog
   * serves. Absent = the layeringBackEdge family answers built:false.
   */
  layering: LayeringReading | undefined;
  /**
   * The whole-repo hub-like verdict over the same partition (bd
   * tea-rags-mcp-89k7k.1.19.4): counts, foundation and cuts the report's hub
   * detector reads. Absent = the hubLike family answers built:false.
   */
  hubLike: HubLikeDependencyReading | undefined;
  /** Absent = the declaredBoundaries family answers nothing, not even a status row. */
  boundaries: DiffDetectorBoundaryReading | undefined;
  /** The wiring's reason for an absent split/merge port, defaulted by the run. */
  splitMergeAbsentReason: string;
  /** BFS hop cap for cycle traces, defaulted by the run. */
  maxTraceHops: number;
  /** Minimum component `connectionCount` the main-sequence family judges, defaulted by the run. */
  minConnectionCount: number;
  /**
   * The whole-repo report's main-sequence distance threshold
   * (`summary.distanceThreshold`); undefined = not served, and no mainSequence
   * finding is attributed `preExisting`.
   */
  mainSequenceDistanceThreshold: number | undefined;
}

/** One detector family: judges the shared context, answers its findings and its (unstamped) status row. */
export interface DiffFamilyDetector {
  readonly family: DiffDetectorFamily;
  judge: (context: DiffFamilyDetectorContext) => {
    findings: readonly DiffDetectorFinding[];
    /** `undefined` = the family does not apply to this project, and the run lists no row for it. */
    status: DiffDetectorStatus | undefined;
  };
}
