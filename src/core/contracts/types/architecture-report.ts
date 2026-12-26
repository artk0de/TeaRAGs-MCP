/**
 * The boundary-diagnostics finding contract (bd tea-rags-mcp-0e4vf) — the
 * typed findings, root causes and summaries the architecture report is built
 * from, in one home. A new detector shape is added ONCE here: the public DTO
 * (`api/public/dto/architecture.ts`) re-exports this surface, and the
 * boundary-diagnostics domains source from it the vocabulary their detectors
 * share with the report (leak kinds, zones, file edges, keep costs), instead
 * of every surface hand-syncing its own copy.
 *
 * The report answers "is the code laid out correctly", not "is it dangerous to
 * touch" (that is risk-assessment's question). It is a list of typed
 * violations, each carrying the evidence that makes it one, plus root-cause
 * groups and the exclusion summary. Every finding names its `detector`:
 * `stableDependencies` (Stable Dependencies Principle) and
 * `leakingAbstraction` (A4, bd tea-rags-mcp-jetrd — imports past a facade the
 * module's importers adopted) and `silentCoupling` (A2, bd tea-rags-mcp-b4dcz —
 * files that change together with no structural link, judged over the
 * codegraph's temporal co-change sub-graph). Later boundary detectors (epic r8hme) extend the
 * `ArchitectureViolation` / `ArchitectureRootCause` unions and
 * `ArchitectureReportSummary`.
 */

import type { BoundaryBreachKind } from "./boundary-policy.js";
import type { EdgeOrigin } from "./codegraph-residual.js";
import type { ChangeReasonsUnavailable, CochangeBurstWindowMethod, ModuleChangeReasons, RelPath } from "./codegraph.js";
import type { EmptyAnswerExplanation } from "./empty-answer.js";
import type { WorkingTreeMarker } from "./working-tree.js";

/** How the layer map view picks its nodes (bd tea-rags-mcp-r8hme.26). */
export interface ArchitectureLayerMapOptions {
  /**
   * Picomatch glob: nodes whose path matches live inside the map; edges
   * crossing the boundary are kept as boundary findings naming the external
   * component and its GLOBAL level. Absent: the whole repository.
   */
  scopePathPattern?: string;
  /** `file` nodes are files; `directory` nodes are components (default). */
  granularity?: "directory" | "file";
  /**
   * With `directory`: collapse every directory DEEPER than this many segments
   * below the scope root into its ancestor — 0 collapses the whole scope into
   * one node.
   */
  directoryDepth?: number;
}

/** Where a dependency's target sits relative to its source, by directory. */
export type ArchitectureDirectoryRelation = "same" | "descendant" | "ancestor" | "disjoint";

/** One file edge carrying a component dependency. */
export interface ArchitectureFileEdge {
  sourceRelPath: RelPath;
  targetRelPath: RelPath;
  /**
   * Confidence-weighted resolved calls across the edge; 0 for a call-free
   * dependency — a constant, a type used as a value, a JSX element, or a
   * re-export. The two name lists below are what tells those apart.
   */
  callWeight: number;
  /**
   * Export names the source's imports of the target bind (unioned per edge, as
   * `FileEdgeExportNames` carries them) — present when the walker recorded
   * any. A list holding only types marks the edge type-as-value; a runtime
   * name beside them means the dependency loads.
   */
  importedExportNames?: string[];
  /** Export names the source re-exports from the target — a re-export edge is call-free by construction, not type-only. */
  reexportedExportNames?: string[];
  /** Exposed → forwarded name table when the re-export renames (bd tea-rags-mcp-zl3so); read via `exposedReexportNames`. */
  reexportedExportBindings?: Record<string, string>;
}

/**
 * Why a component dependency violates Stable Dependencies (bd tea-rags-mcp-r8hme.7).
 * Coupling counts DISTINCT FILES across the component border (Martin counts classes).
 */
export interface StableDependencyViolationEvidence {
  /** Martin instability I = Ce / (Ca + Ce) of the source component. */
  sourceInstability: number;
  /** Martin instability of the target component. */
  targetInstability: number;
  /** `targetInstability − sourceInstability`, above the tolerance. The severity. */
  instabilityDelta: number;
  /** Ca: files outside the source component depending on it. */
  sourceAfferentCount: number;
  /** Ce: files inside the source component depending outward. */
  sourceEfferentCount: number;
  targetAfferentCount: number;
  targetEfferentCount: number;
  /** Confidence-weighted resolved calls across the carrying file edges. */
  callWeight: number;
  /** Where the target component's directory sits relative to the source's. */
  directoryRelation: ArchitectureDirectoryRelation;
  /** File edges carrying the dependency. */
  fileEdgeCount: number;
  /** The carrying file edges, heaviest call weight first, capped at 5. */
  fileEdges: ArchitectureFileEdge[];
  /**
   * The source component is a composition root (bd tea-rags-mcp-r8hme.51),
   * measured: it holds a module facade nothing in the project imports (bd
   * tea-rags-mcp-r8hme.52.4 — no path list decides it). The root's JOB is
   * assembling unstable concretes, so an SDP delta sourced from it is
   * inherent to that job. The
   * violation still stands — this is triage data for the reader, never a
   * suppression (the `foundationTerminal` spirit). Present only when true.
   */
  compositionRoot?: true;
  /**
   * Every file edge carrying the dependency leaves a composition TABLE (bd
   * tea-rags-mcp-r8hme.52.17), measured: a file whose dependency edges all
   * carry no call (registration / routing wiring) and that reaches an outlier
   * number of distinct components — Otsu over the callWeight-0 files'
   * distinct-component counts, gated by the shared separability gate
   * (`summary.compositionTableCut`). Triage data, never a suppression.
   * Present only when true.
   */
  compositionTable?: true;
  /**
   * The source component is its parent's SURFACE (bd tea-rags-mcp-r8hme.52.17),
   * measured: most of its afferent files sit outside its parent namespace /
   * directory and most of its efferent targets inside it — a domain's own API
   * over the domain's internals. Triage data, never a suppression. Present
   * only when true.
   */
  parentSurface?: true;
}

/**
 * A stable component depending on a less stable one. A component is a module
 * whose facade the leaking-abstraction detector measured (its directory
 * subtree), or a plain directory; `""` is the repository root.
 */
export interface StableDependencyArchitectureViolation {
  detector: "stableDependencies";
  sourceComponent: string;
  targetComponent: string;
  evidence: StableDependencyViolationEvidence;
}

/**
 * How an edge into a module with an adopted facade leaks past it:
 * `bypass` = the facade itself imports the target (the importer could have
 * gone through it), `internal-reach` = the facade does not.
 */
export type FacadeLeakKind = "bypass" | "internal-reach";

/**
 * How a facade-leak violation's `kind` was decided (bd tea-rags-mcp-r8hme.43):
 * `names` = the edge and the facade both recorded export names and the kind
 * came from comparing them, `file-rule` = names were unavailable (absent on
 * either side, or the facade has no edge to the target at all) and the
 * file-level rule — `bypass` iff the facade has an edge to the target —
 * decided. A `file-rule` bypass is NOT certification that the facade already
 * exposes the imported names.
 */
export type FacadeLeakKindBasis = "names" | "file-rule";

/** Why an edge into a module is a leaking-abstraction violation. */
export interface FacadeLeakViolationEvidence {
  /** The innermost module with an active boundary the edge leaks past. */
  moduleDir: string;
  /** Its entry file (facade). */
  facadeRelPath: RelPath;
  /** facadeImporterCount / (facadeImporterCount + deepImporterCount). */
  adoption: number;
  /** Distinct external importers going only through the facade. */
  facadeImporterCount: number;
  /** Distinct external importers reaching a non-entry file (a file doing both counts here). */
  deepImporterCount: number;
  /** Confidence-weighted resolved calls across the edge; 0 for a call-free dependency. */
  callWeight: number;
  /**
   * Names the import takes from the target (`default`; `*` = whole module).
   * Present when the index recorded them — the kind is then decided by names.
   */
  importedNames?: string[];
  /** `internal-reach` decided by names: the imported names the facade does not expose. */
  nonExportedNames?: string[];
  /**
   * How `kind` was decided (bd tea-rags-mcp-r8hme.43) — see
   * {@link FacadeLeakKindBasis}. Absent only where the detector ran before the
   * field existed.
   */
  kindBasis?: FacadeLeakKindBasis;
  /**
   * Whether the re-export recipe — export the leaked names from the module's
   * facade and point the violating importer at it — would close an import
   * cycle: the facade's own import graph already reaches the violating
   * importer, so the recipe's rewrite (source → facade) closes
   * source → facade →* source (bd tea-rags-mcp-89k7k.3, endpoint per bd
   * tea-rags-mcp-89k7k.17). Applied for real on the explore strategies, that
   * re-export broke 9 suites at collection with "Class extends value
   * undefined" (bd tea-rags-mcp-0qaht.31). Absent only where the detector ran
   * before the field existed.
   */
  reExportUnsafe?: boolean;
  /**
   * The first found facade→…→source import path, facade first — file evidence
   * for {@link reExportUnsafe}; present only when it is true, capped at 8
   * files (reachability deeper than the cap counts as absent).
   */
  reExportCyclePath?: RelPath[];
}

/** A file outside a module importing one of its non-entry files while its peers use the facade. */
export interface FacadeLeakArchitectureViolation {
  detector: "leakingAbstraction";
  kind: FacadeLeakKind;
  sourceRelPath: RelPath;
  targetRelPath: RelPath;
  evidence: FacadeLeakViolationEvidence;
}

/**
 * Which privacy convention a `conventionPrivacy` leak broke:
 * `python-underscore` = a `_name` member used from another package directory,
 * `ruby-send-private` = `send(:name)` into a private / protected method from
 * outside its class.
 */
export type ConventionPrivacyRule = "python-underscore" | "ruby-send-private";

/** Why a method edge is a convention-privacy leak (bd tea-rags-mcp-r8hme.1). */
export interface ConventionPrivacyViolationEvidence {
  sourceSymbolId: string;
  targetSymbolId: string;
  rule: ConventionPrivacyRule;
  /** `"model"` when a residual-resolution verdict produced the edge; absent on a static edge. */
  origin?: EdgeOrigin;
  /** Provider id of a model edge. */
  model?: string;
  /** Provider probability of a model edge. */
  p?: number;
}

/** A member private only by convention, reached from where the convention forbids. */
export interface ConventionPrivacyArchitectureViolation {
  detector: "leakingAbstraction";
  kind: "conventionPrivacy";
  sourceRelPath: RelPath;
  targetRelPath: RelPath;
  evidence: ConventionPrivacyViolationEvidence;
}

export type LeakingAbstractionArchitectureViolation =
  | FacadeLeakArchitectureViolation
  | ConventionPrivacyArchitectureViolation;

/**
 * How much of a silently coupled pair the structural graph can see:
 * `both-walked` = both files are walked code, so the missing edge is evidence;
 * `one-walked` = the other file is not walked (config, data, build script), so
 * no edge could ever join them.
 */
export type SilentCouplingStructuralVisibility = "both-walked" | "one-walked";

/** Why a co-change pair is a silent-coupling violation (bd tea-rags-mcp-b4dcz). */
export interface SilentCouplingViolationEvidence {
  /** Change bundles (author bursts) touching both files. */
  support: number;
  /** P(target changes | source changes). */
  confidenceAB: number;
  /** P(source changes | target changes). */
  confidenceBA: number;
  /** Observed co-change over what independence predicts; always > 1 here. */
  lift: number;
  /**
   * The larger direction's 95% Wilson lower bound on the conditional co-change
   * rate — how sure the history is that one file's change brings the other's.
   * The severity.
   */
  strength: number;
  /**
   * λ — the support the significance gate's configuration null predicts from
   * the two files' change counts, 3 decimals (bd tea-rags-mcp-89k7k.1.14).
   * Absent when the co-change read carried no bundle membership.
   */
  expectedSupport?: number;
  /** Unix seconds of the latest bundle touching both. */
  lastCoChangeAt: number;
  /** A few shas that touched both, newest first. */
  sampleCommits: string[];
  structuralVisibility: SilentCouplingStructuralVisibility;
  /** Where the target's directory sits relative to the source's. */
  directoryRelation: ArchitectureDirectoryRelation;
  /**
   * Only on a pair in `summary.silentCoupling.explainedPairs` (bd
   * tea-rags-mcp-r8hme.13): the shared neighbour both files import, or one
   * reaches the other through, and its weight ln(N / fanIn), 3 decimals. A
   * violation never carries it.
   */
  explainedBy?: { relPath: RelPath; weight: number };
}

/**
 * Two files that change together strongly while no import, re-export or
 * resolved call joins them. The pair is undirected: `sourceRelPath` is the
 * lexicographically smaller path.
 */
export interface SilentCouplingArchitectureViolation {
  detector: "silentCoupling";
  sourceRelPath: RelPath;
  targetRelPath: RelPath;
  evidence: SilentCouplingViolationEvidence;
}

/** One partner of a grouped silent-coupling finding (bd tea-rags-mcp-89k7k.1.14). */
export interface SilentCouplingGroupPartner {
  relPath: RelPath;
  /** Change bundles touching both files. */
  support: number;
  /** λ the configuration null predicts, 3 decimals; absent without bundle membership. */
  expectedSupport?: number;
  /** The pair's Wilson-lower-bound strength. */
  strength: number;
}

/**
 * The ready-to-run drill into a grouped silent-coupling finding: the
 * `find_co_changed` call listing that file's co-change partners. `files` and
 * `limit` are the call's params; `hint` is the detector's template naming
 * those fields (`files: drillDown.files`), never their values, so every row of
 * a detector shares it (bd tea-rags-mcp-4c129).
 */
export interface SilentCouplingGroupDrillDown {
  tool: "find_co_changed";
  files: RelPath[];
  limit: number;
  hint: string;
}

/**
 * Two or more admitted silent-coupling pairs sharing one endpoint, listed as
 * ONE finding (bd tea-rags-mcp-89k7k.1.14) — a key-addressed file (a locale
 * file beside every component reading it) otherwise fills the section. The
 * pairs are each statistically real; grouping is presentation only. Greedy:
 * the endpoint with the most admitted pairs first, ties by code-point order;
 * a pair belongs to exactly one group or stays a pair finding.
 */
export interface SilentCouplingGroupArchitectureViolation {
  detector: "silentCoupling";
  kind: "group";
  /** The shared endpoint. */
  relPath: RelPath;
  subject: string;
  /** Pairs in the group — every one listed in `partners`. */
  partnerCount: number;
  evidence: {
    /** The strongest partners (≤ 3), strongest first. */
    topPartners: SilentCouplingGroupPartner[];
    maxStrength: number;
    drillDown: SilentCouplingGroupDrillDown;
  };
  /** Every partner, strongest first — nothing the grouping took is lost. */
  partners: SilentCouplingGroupPartner[];
}

/** Where a component far from the main sequence sits (bd tea-rags-mcp-r8hme.8). */
export type MainSequenceZone = "pain" | "uselessness";

/** Why a component is off the main sequence. */
export interface MainSequenceViolationEvidence {
  /** `pain` = A + I < 1: stable and concrete. `uselessness` = A + I > 1: unstable and abstract. */
  zone: MainSequenceZone;
  /** D = |A + I - 1| — the severity. */
  distance: number;
  /** A = abstract / (abstract + concrete) types. */
  abstractness: number;
  /** I = Ce / (Ca + Ce) of the component. */
  instability: number;
  abstractTypeCount: number;
  concreteTypeCount: number;
  afferentCount: number;
  efferentCount: number;
  fileCount: number;
  /** Files of the component the type census never ran over. */
  unmeasuredFileCount: number;
  /**
   * How often the component changes, judged against the adaptive volatility
   * cut (bd tea-rags-mcp-r8hme.14). Present when the gate ran and a file of
   * the component carries `git.file.commitCount`.
   */
  volatility?: MainSequenceComponentVolatilityEvidence;
  /**
   * The component is an entry surface (bd tea-rags-mcp-zh3l0), measured: it
   * holds a module facade nothing in the project imports (bd
   * tea-rags-mcp-r8hme.52.4 — no path list decides it). Nothing imports an
   * entry surface, so its distance from the main sequence is placement, not
   * defect — the unstable end is
   * where an entry BELONGS. The violation still stands — triage data for the
   * reader, never a suppression (the `compositionRoot` spirit). Present only
   * when true.
   */
  entryPoint?: true;
}

/** A component's volatility: mean `git.file.commitCount` over its measured files. */
export interface MainSequenceComponentVolatilityEvidence {
  /** Mean commits per file over the git window, 3 decimals. */
  value: number;
  /** Files of the component carrying a commit count. */
  measuredFileCount: number;
  /** The cut `value` had to reach (and exceed the median file), 3 decimals. */
  threshold: number;
  /** `volatile` keeps a pain component reported; `calm` drops it into `excluded.stableConcreteCalm`. */
  label: "volatile" | "calm";
}

/**
 * A component far from Martin's main sequence A + I = 1 — the Stable
 * Abstractions Principle: the more a component is depended on, the more of it
 * should be abstract.
 */
export interface MainSequenceArchitectureViolation {
  detector: "mainSequence";
  component: string;
  componentKind: "module" | "namespace" | "directory";
  /** The module's entry file; `null` for a directory component. */
  facadeRelPath: RelPath | null;
  evidence: MainSequenceViolationEvidence;
}

/** One component on either side of a hub — a dependent or a dependency — as one aggregated component dependency. */
export interface HubLikeDependencyNeighbourEvidence {
  component: string;
  /** Where the dependency's target sits relative to its source, by directory. */
  directoryRelation: ArchitectureDirectoryRelation;
  /** How many file edges carry the dependency. */
  fileEdgeCount: number;
  /** Sum of the carried file edges' call weights. */
  callWeight: number;
}

/** How often a hub changes: mean `git.file.commitCount` over its measured files. */
export interface HubLikeDependencyChurnEvidence {
  /** Mean commits per file over the git window, 3 decimals. */
  value: number;
  /** Files of the hub carrying a commit count. */
  measuredFileCount: number;
}

/** Why a component is a hub-like dependency (bd tea-rags-mcp-r8hme.47). */
export interface HubLikeDependencyViolationEvidence {
  /** Ca: distinct files outside the component with an edge into it — above the afferent cut. */
  afferentCount: number;
  /** Ce: distinct files inside the component with an edge out of it — above the efferent cut. */
  efferentCount: number;
  /** I = Ce / (Ca + Ce), 3 decimals — near 0.5 is why SDP stays silent on a hub. */
  instability: number;
  fileCount: number;
  /** Components with a dependency into the hub. */
  dependentComponentCount: number;
  /** Components the hub depends on. */
  dependencyComponentCount: number;
  /** The heaviest dependents (most file edges, then call weight), capped. */
  topDependents: HubLikeDependencyNeighbourEvidence[];
  /** The heaviest dependencies (most file edges, then call weight), capped. */
  topDependencies: HubLikeDependencyNeighbourEvidence[];
  /** Components that reach the hub through component dependencies, transitively — the reach of a change to it. */
  transitiveImpact: number;
  /** Present when git data was available and a file of the hub carries a commit count. */
  churn?: HubLikeDependencyChurnEvidence;
  /**
   * The component is a composition root, measured: it holds a module facade
   * nothing in the project imports (bd tea-rags-mcp-r8hme.52.4). Wiring many
   * components to many consumers is its job, so the hub shape is expected
   * there. Triage data,
   * never a suppression. Present only when true.
   */
  compositionRoot?: true;
  /**
   * The hub holds a composition TABLE file (bd tea-rags-mcp-r8hme.52.17) —
   * see `StableDependencyViolationEvidence.compositionTable`. Triage data,
   * never a suppression. Present only when true.
   */
  compositionTable?: true;
  /**
   * The hub is its parent's SURFACE (bd tea-rags-mcp-r8hme.52.17) — see
   * `StableDependencyViolationEvidence.parentSurface`. Triage data, never a
   * suppression. Present only when true.
   */
  parentSurface?: true;
}

/**
 * Arcan's hub-like dependency: a component many depend on that itself depends
 * on many. Its I sits near 0.5, so the Stable Dependencies check does not flag
 * it and the main sequence may read it as healthy — yet a change on either
 * side ripples through it.
 */
export interface HubLikeDependencyArchitectureViolation {
  detector: "hubLikeDependency";
  component: string;
  componentKind: "module" | "namespace" | "directory";
  /** The module's entry file; `null` for a directory component. */
  facadeRelPath: RelPath | null;
  evidence: HubLikeDependencyViolationEvidence;
}

/**
 * What a `layering` finding says (bd tea-rags-mcp-r8hme.22): `knot` — a
 * multi-component cycle, `backEdge` — the minority-weight direction inside
 * one, `abstractionBypass` — a consumer reaching a measured-concrete component
 * past the measured-abstract one beneath it; informational:
 * `compositionCycle` (a parent and its own nested directories cycling),
 * `island` (nothing depends on it, and it does not reach the top).
 */
export type LayeringViolationKind = "knot" | "backEdge" | "abstractionBypass" | "compositionCycle" | "island";

/** One edge the knot's feedback arc set removes, with the file edges that carry it. */
export interface LayeringFeedbackEdge {
  sourceComponent: string;
  targetComponent: string;
  /** Sum of the carried file edges' call weights — the weight the cut pays. */
  callWeight: number;
  /** The carrying file edges, heaviest call weight first, capped at 5. */
  fileEdges: ArchitectureFileEdge[];
}

/** Why these components form one knot. */
export interface LayeringKnotViolationEvidence {
  /**
   * The greedy weighted feedback arc set (Eades–Lin–Smyth) that dissolves the
   * knot — the first 10 by call weight; `cutEdgeCount` keeps the total.
   */
  feedbackArcSet: LayeringFeedbackEdge[];
  /** How many edges the feedback arc set holds. */
  cutEdgeCount: number;
  /** Distinct levels the members occupy once the feedback arc set is cut. */
  levelsAfterCut: number;
  /**
   * How many members the knot has — in scope only when scoped (the whole knot
   * is `memberCount + outOfScopeMemberCount`); `components` lists the first 20.
   */
  memberCount: number;
  /**
   * Max member instability minus min, 3 decimals (bd tea-rags-mcp-r8hme.32):
   * a spread above 0 is an SDP break inside the cycle — a stable member
   * leaning on volatile peers or the reverse; 0 is a tangle of alike members.
   * Knot findings rank by it.
   */
  instabilitySpread: number;
  /**
   * Members the pathPattern scope dropped (the knot lists only in-scope
   * members) — present only when scoped.
   */
  outOfScopeMemberCount?: number;
  /**
   * Feedback-arc-set edges no in-scope file carries, dropped from
   * `feedbackArcSet` — present only when scoped. `cutEdgeCount` and
   * `levelsAfterCut` still describe the whole knot.
   */
  outOfScopeFeedbackEdgeCount?: number;
  /** How to page this WHOLE knot — computed before the member cap and any scope projection. */
  drillDown: LayeringKnotDrillDown;
}

/** The handles that reach one whole knot (bd tea-rags-mcp-r8hme.38). */
export interface LayeringKnotDrillDown {
  /** The knot's first member by Ca — pass it as `knotOf`. */
  knotOf: string;
  /** Deepest common ancestor directory of every member plus `/**`; absent when that is the repository root. */
  pathPattern?: string;
  hint: string;
}

/**
 * The knot VIEW (bd tea-rags-mcp-r8hme.38), present only when the request
 * carried `knotOf`. Level and depth are whole-graph; the knot page follows the
 * request's `pathPattern` projection like the knot finding does.
 */
export interface ArchitectureKnotView {
  component: string;
  inKnot: boolean;
  level: number;
  depth: number;
  offset: number;
  limit: number;
  /** Present when `inKnot`. */
  knot?: ArchitectureKnotPage;
}

/**
 * One knot member and its Martin coupling on the layering (DOMAIN) partition
 * (bd tea-rags-mcp-r8hme.39) — the stable member a cycle drags in is the one
 * with the lowest instability.
 */
export interface ArchitectureKnotMember {
  component: string;
  /** Ce / (Ca + Ce), rounded to 3 decimals. */
  instability: number;
  /** Ca: distinct files outside the component with an edge into it. */
  afferentCount: number;
  /** Ce: distinct files inside the component with an edge out of it. */
  efferentCount: number;
}

/**
 * What keeping one cut edge costs (bd tea-rags-mcp-r8hme.40): the knot's
 * internal edges with every OTHER cut edge removed, priced on the whole knot
 * even when the page is a pathPattern projection.
 */
export interface LayeringKeepCost {
  /** Members that fall back into a cycle. 0 = the greedy cut includes this edge needlessly; it can stay. */
  recollapsedMemberCount: number;
  /** Distinct levels the members occupy, re-collapsed cycles condensed, components outside the knot at their levels. */
  levelsAfterKeep: number;
}

/** A cut edge on the knotOf page, with what keeping it would cost. */
export interface LayeringKnotPageFeedbackEdge extends LayeringFeedbackEdge {
  keepCost: LayeringKeepCost;
}

/** One page of a knot: members and cut edges both windowed at `[offset, offset + limit)`. */
export interface ArchitectureKnotPage {
  /** This page of the members, most depended-on (Ca) first, then path. */
  members: ArchitectureKnotMember[];
  /** Members before paging — in scope only when scoped. */
  memberCount: number;
  /** Whole-knot max − min member instability, rounded to 3 decimals — the knot finding's ranking key. */
  instabilitySpread: number;
  /** This page of the feedback arc set, heaviest call weight first, each with its keep cost. */
  feedbackArcSet: LayeringKnotPageFeedbackEdge[];
  /** Whole-knot cut size. */
  cutEdgeCount: number;
  levelsAfterCut: number;
  /** A composition cycle (a directory with its own nested ones), not a layering knot. */
  composition: boolean;
  /** Back-edge findings with both ends in the knot, report order, first `limit` (not paged by `offset`). */
  backEdges: LayeringBackEdgeArchitectureViolation[];
  /** Members the pathPattern scope dropped — present only when scoped. */
  outOfScopeMemberCount?: number;
  /** Cut edges no in-scope file carries — present only when scoped. */
  outOfScopeFeedbackEdgeCount?: number;
  /** The next page's `offset`; present while members or cut edges remain. */
  nextOffset?: number;
}

/** A multi-component strongly-connected set of the component graph. */
export interface LayeringKnotArchitectureViolation {
  detector: "layering";
  kind: "knot";
  /** Members, most depended-on (Ca) first, then path — the first 20; `evidence.memberCount` keeps the total. */
  components: string[];
  evidence: LayeringKnotViolationEvidence;
}

/** Why an edge inside a knot is the back-edge. */
export interface LayeringBackEdgeViolationEvidence {
  /** The back edge's weight — the minority direction. */
  callWeight: number;
  /** The majority direction's weight; equal weights are never judged. */
  counterFlowWeight: number;
  fileEdgeCount: number;
  /** The carrying file edges, heaviest call weight first, capped at 5. */
  fileEdges: ArchitectureFileEdge[];
}

/** The minority-weight direction inside a knot. */
export interface LayeringBackEdgeArchitectureViolation {
  detector: "layering";
  kind: "backEdge";
  sourceComponent: string;
  targetComponent: string;
  evidence: LayeringBackEdgeViolationEvidence;
}

/** Why a consumer→concrete edge is an abstraction bypass. */
export interface LayeringAbstractionBypassViolationEvidence {
  /** The measured-abstract component beneath, which the consumer never touches. */
  bypassedComponent: string;
  /** A of the concrete component, from the walker's type census, 3 decimals. */
  concreteAbstractness: number;
  /** A of the bypassed component, 3 decimals. */
  bypassedAbstractness: number;
  /** Confidence-weighted resolved calls across the consumer→concrete edge. */
  callWeight: number;
  /**
   * The implementation evidence (bd tea-rags-mcp-r8hme.52.6): a consumer file
   * imports `implementerTypeName` (declared in `implementerRelPath`, inside
   * the concrete component), whose DIRECT supertype `abstractionTypeName` is
   * declared in `abstractionRelPath`, inside the bypassed component — the
   * abstraction the consumer could have depended on instead. The
   * code-point-smallest such chain.
   */
  implementedBy: {
    consumerRelPath: string;
    implementerTypeName: string;
    implementerRelPath: string;
    abstractionTypeName: string;
    abstractionRelPath: string;
  };
}

/** A consumer reaching a measured-concrete component that depends on a measured-abstract one below. */
export interface LayeringAbstractionBypassArchitectureViolation {
  detector: "layering";
  kind: "abstractionBypass";
  /** The consumer. */
  sourceComponent: string;
  /** The concrete component reached. */
  targetComponent: string;
  evidence: LayeringAbstractionBypassViolationEvidence;
}

/** Why a cycle is composition, not a layering defect. */
export interface LayeringCompositionCycleViolationEvidence {
  /**
   * The parent↔nested pairs inside the cycle, each named once — the first 10
   * by parent then nested path; `nestedPairCount` keeps the total.
   */
  nestedPairs: { parentComponent: string; nestedComponent: string }[];
  /** How many parent↔nested pairs the cycle holds. */
  nestedPairCount: number;
  /**
   * How many members the cycle has — in scope only when scoped (the whole
   * cycle is `memberCount + outOfScopeMemberCount`); `components` lists the first 20.
   */
  memberCount: number;
  /** Members the pathPattern scope dropped — present only when scoped. */
  outOfScopeMemberCount?: number;
}

/** A parent and its own nested directories cycling — informational. */
export interface LayeringCompositionCycleArchitectureViolation {
  detector: "layering";
  kind: "compositionCycle";
  /** Members, most depended-on (Ca) first, then path — the first 20; `evidence.memberCount` keeps the total. */
  components: string[];
  evidence: LayeringCompositionCycleViolationEvidence;
}

/** Why a component is a detached island. */
export interface LayeringIslandViolationEvidence {
  /** Longest dependency path from the sinks — a low height is no foundation. */
  height: number;
  /** Longest dependency path from the roots: 0 — nothing depends on it. */
  depth: number;
  afferentCount: number;
  instability: number;
}

/** A component nothing depends on that does not reach the top of the stack — informational. */
export interface LayeringIslandArchitectureViolation {
  detector: "layering";
  kind: "island";
  component: string;
  evidence: LayeringIslandViolationEvidence;
}

export type LayeringArchitectureViolation =
  | LayeringKnotArchitectureViolation
  | LayeringBackEdgeArchitectureViolation
  | LayeringAbstractionBypassArchitectureViolation
  | LayeringCompositionCycleArchitectureViolation
  | LayeringIslandArchitectureViolation;

/** The inferred layering of the whole graph, as the `layering` summary reports it. */
export interface LayeringReportSummary {
  componentCount: number;
  /** Component dependencies the model judged — every entry of the component graph. */
  componentEdgeCount: number;
  /** Number of distinct levels, 0-based; 0 when the graph holds no layering edge. */
  levelCount: number;
  /** Share of components outside non-trivial SCCs, 3 decimals; 0 for an empty graph. */
  coverage: number;
  /** Spearman rank correlation of level vs instability, 3 decimals; 0 under two judged components. */
  coherence: number;
  knotCount: number;
  backEdgeCount: number;
  abstractionBypassCount: number;
  compositionCycleCount: number;
  islandCount: number;
  /** Violation findings only: knots, back-edges and abstraction bypasses. */
  violationCount: number;
  /** Informational findings: composition cycles and detached islands (bd tea-rags-mcp-wzq9i). */
  informationalCount: number;
  /**
   * Findings no file matching `pathPattern` carries; present only when scoped.
   * Levels, coverage and coherence stay whole-graph under a scope.
   */
  outOfScopeFindingCount?: number;
  /**
   * The measured foundation (bd tea-rags-mcp-89k7k.35.11): components at L0
   * whose measured abstractness is 1. Absent when no component qualifies.
   * `terminalComponents` (bd tea-rags-mcp-r8hme.52.3): the components outside
   * any knot with at least one dependency, every one landing in the foundation.
   * Present only when one qualifies.
   */
  foundation?: { components: string[]; terminalComponents?: string[] };
}

/**
 * The raw git readings one file's maintenance cost is read from (bd
 * tea-rags-mcp-r8hme.20) — the payload's `git.file.commitCount`,
 * `git.file.bugFixRate` (0–100) and `git.file.ageDays`, verbatim.
 */
export interface GitFileMaintenanceSignals {
  commitCount: number;
  bugFixRate: number;
  ageDays: number;
}

/**
 * One file's maintenance cost (bd tea-rags-mcp-r8hme.20). Each 0–1 signal is
 * the file's POSITION in the collection's own distribution of that reading —
 * the share of measured files strictly below it, scaled so the least active
 * file reads 0 and the most active reads 1 — so no threshold is tuned to any
 * one codebase. `cost = churn × (1 + bugFix + recency) / 3`: churn is the base
 * (a file nobody changes costs nothing to maintain, whatever its bug-fix share
 * of one commit says), bug-fix share and recency raise it.
 */
export interface ArchitectureFileMaintenanceCost {
  relPath: RelPath;
  /** 0–1, 3 decimals. */
  cost: number;
  /**
   * Mid-rank position of `cost` among every measured file's cost (bd
   * tea-rags-mcp-afyku), 3 decimals: ties share their mean rank, so the
   * positions of all files average 0.5 — what a violation's
   * `meanPosition` is scored against.
   */
  costPosition: number;
  /** Position of `commitCount`, 3 decimals. */
  churn: number;
  /** Position of `bugFixRate`, 3 decimals. */
  bugFix: number;
  /** Position of `ageDays`, inverted — the youngest file reads 1. 3 decimals. */
  recency: number;
  commitCount: number;
  bugFixRate: number;
  ageDays: number;
}

/**
 * What a violation costs to maintain (bd tea-rags-mcp-r8hme.20, after
 * DV8 / Xiao-Cai "architecture roots": a modularity violation costs the extra
 * maintenance of the files carrying it). The carrying files are the files on
 * the edges that MAKE the violation (bd tea-rags-mcp-afyku): its file
 * endpoints; every file edge of a component edge (SDP, back-edge,
 * abstraction bypass) or of a knot's feedback-arc set; a hub's files on its
 * afferent/efferent edges; a zone-of-pain component's files its dependents
 * reach; every file of an island or a zone-of-uselessness component (no edge
 * carries a missing dependent). Absent when the git trajectory measured none.
 */
export interface ArchitectureMaintenanceCost {
  /**
   * 0–1, 3 decimals: the empirical-Bayes shrunken mean of the carriers' cost
   * positions, `0.5 + (meanPosition − 0.5) · n / (n + n₀)` over
   * n = `measuredFileCount`. n₀ = (1/12) / σ²_between, σ²_between estimated
   * by method of moments over every violation ranked in the same answer (all
   * families of a report; one review's findings): a mean over few carriers is
   * pulled toward 0.5, a mean over many keeps its value. Every score reads
   * 0.5 when the means spread no more than carrier noise predicts, or fewer
   * than two violations are measured. Comparable across families within one
   * answer; the list is ordered by it, costliest first.
   */
  score: number;
  /** Mean `costPosition` over the measured carrying files — the raw statistic `score` ranks, 0–1, 3 decimals. */
  meanPosition: number;
  /** Carrying files the violation names. */
  fileCount: number;
  /** Of those, the files with git readings — the ones `score` is over. */
  measuredFileCount: number;
  /** The costliest carrying file and the signals behind its cost. */
  hottestFile: ArchitectureFileMaintenanceCost;
}

/** The maintenance-cost field every listed violation may carry (bd tea-rags-mcp-r8hme.20). */
export interface ArchitectureMaintenanceCostTag {
  maintenanceCost?: ArchitectureMaintenanceCost;
}

/**
 * How much a structural violation costs in practice (bd tea-rags-mcp-r8hme.53):
 * `structural` = wrong direction, no evidence that change crosses it;
 * `active` = at least one carrying file edge co-changes beyond the
 * configuration null (the co-change significance gate, BH over the full
 * family); `critical` = active, and a source file of an admitted edge reaches
 * a share of the system above the repo's reach cut. Ordered
 * structural < active < critical.
 */
export type ArchitectureViolationImpactTier = "structural" | "active" | "critical";

/** One carrying file edge, by its endpoints. */
export interface ArchitectureFileEdgeEndpoints {
  sourceRelPath: RelPath;
  targetRelPath: RelPath;
}

/** Why a violation sits in its tier. */
export interface ArchitectureViolationImpactTierEvidence {
  /** Carrying file edges whose pair the co-change gate admits — over the FULL carrier list, not the listed sample. */
  admittedCarrierPairCount: number;
  /** Carrying file edges judged: every one, minus pairs with a test, generated, documentation or version-manifest endpoint. */
  carrierPairCount: number;
  /** Up to 3 admitted carrying edges. */
  admittedCarrierPairs: ArchitectureFileEdgeEndpoints[];
  /**
   * The furthest-reaching source file of an admitted edge: files transitively
   * depending on it, as a share of the judged graph's other files (3
   * decimals). Present when some edge is admitted; the cut it is compared to
   * is `summary.impactTiers.reachCut`.
   */
  sourceReach?: { relPath: RelPath; dependentCount: number; share: number };
}

/**
 * The impact tier a tierable violation (and the root cause grouping such
 * violations) carries — absent on a detector the tiers do not apply to, and on
 * every violation when the co-change history is missing.
 */
export interface ArchitectureViolationImpactTierTag {
  tier?: ArchitectureViolationImpactTier;
  tierEvidence?: ArchitectureViolationImpactTierEvidence;
}

export type ArchitectureViolation = (
  | StableDependencyArchitectureViolation
  | LeakingAbstractionArchitectureViolation
  | SilentCouplingArchitectureViolation
  | SilentCouplingGroupArchitectureViolation
  | ShotgunSurgeryArchitectureViolation
  | MainSequenceArchitectureViolation
  | HubLikeDependencyArchitectureViolation
  | LayeringArchitectureViolation
  | NormArchitectureViolation
  | DeclaredBoundaryArchitectureViolation
) &
  ArchitectureMaintenanceCostTag &
  ArchitectureViolationImpactTierTag;

/**
 * A file edge running against its role pair's established direction (bd
 * tea-rags-mcp-rpx0v, xb669.8): the pair's sign test of n(A→B) against
 * n(B→A) is BH-significant and this edge sits on the minority side.
 */
export interface NormArchitectureViolation {
  detector: "norms";
  kind: "misfit";
  sourceRelPath: RelPath;
  targetRelPath: RelPath;
  evidence: {
    roleSrc: string;
    roleDst: string;
    locality: ArchitectureNormFinding["locality"];
    callWeight: number;
    pairSupport: number;
    pValue: number;
    establishedDirection: ArchitectureNormEstablishedDirection;
  };
}

/** A file edge a declared boundary rule judged, with the reference that is its evidence. */
export interface DeclaredBoundaryFileEdge extends ArchitectureFileEdge {
  importText: string;
}

/**
 * The file edges between two layers that break one rule set of
 * `.tea-rags/boundaries.yml` in one way (bd tea-rags-mcp-r8hme.55).
 */
export interface DeclaredBoundaryArchitectureViolation {
  detector: "declaredBoundaries";
  /** forbidden = undeclared dependency; isolation = between slices of one layer; typeOnlyBreach = a runtime import where only a type-only one is allowed. */
  kind: BoundaryBreachKind;
  /** The yml whose rule the edges break. */
  ruleSource: string;
  sourceLayer: string;
  targetLayer: string;
  /** Heaviest edge first. */
  evidence: { fileEdgeCount: number; fileEdges: DeclaredBoundaryFileEdge[] };
}

/**
 * The layer map VIEW (bd tea-rags-mcp-r8hme.26): levels per node inside a
 * scope, at directory or file granularity, with the boundary edges kept (not
 * dropped) and the move-candidate signal. Lives in the report response under
 * `layerMap`, present only when the request asked for one.
 */
export interface ArchitectureLayerMap {
  /** Present when the request scoped the map. */
  scope?: string;
  granularity: "directory" | "file";
  /** Number of distinct levels, 0-based; 0 when the scope holds no edge. */
  levelCount: number;
  /** By level, then node. */
  nodes: LayerMapNodeDto[];
  /** By member count, then members. */
  knots: LayerMapKnotDto[];
  /** By external component, then source node. */
  boundaryOut: LayerMapBoundaryEdgeDto[];
  /** By external component, then target node. */
  boundaryIn: LayerMapBoundaryEdgeDto[];
  moveCandidates: LayerMapMoveCandidateDto[];
  summary: {
    nodeCount: number;
    innerEdgeCount: number;
    boundaryOutEdgeCount: number;
    boundaryInEdgeCount: number;
  };
}

/** One node of the map with its position in the induced layer stack. */
export interface LayerMapNodeDto {
  /** A component directory, a collapsed directory prefix, or a file path. */
  node: string;
  /** Longest dependency path from the sinks of the induced graph: 0 = foundation. */
  level: number;
  /** Longest path from the roots: 0 = nothing inside depends on it. */
  depth: number;
  inKnot: boolean;
  innerAfferentCount: number;
  innerEfferentCount: number;
}

/** One edge crossing the scope boundary — kept, with the outside endpoint's global level. */
export interface LayerMapBoundaryEdgeDto {
  /** The inside node the edge leaves from (boundary-out). */
  sourceNode?: string;
  /** The inside node the edge enters (boundary-in). */
  targetNode?: string;
  externalComponent: string;
  externalLevel: number;
  callWeight: number;
}

/** An inside node nothing inside depends on whose outward edges point into one other domain. */
export interface LayerMapMoveCandidateDto {
  node: string;
  level: number;
  externalComponent: string;
  callWeight: number;
}

/** One multi-node cycle among the map's nodes, with the cut that levels them. */
export interface LayerMapKnotDto {
  components: string[];
  feedbackArcSet: {
    sourceComponent: string;
    targetComponent: string;
    callWeight: number;
    fileEdges: ArchitectureFileEdge[];
  }[];
  cutEdgeCount: number;
  levelsAfterCut: number;
}

/** Every Stable Dependencies violation into one unstable target component, as one finding. */
export interface StableDependencyArchitectureRootCause {
  detector: "stableDependencies";
  targetComponent: string;
  targetInstability: number;
  /** Stable dependent components affected — the severity. */
  violationCount: number;
  maxInstabilityDelta: number;
  /** Source components, by path. */
  sources: string[];
  /** The target depends back on one of its violating dependents: its instability is self-inflicted. */
  cycleWithDependents: boolean;
}

/** Every leaking-abstraction violation of one module, as one finding. */
export interface LeakingAbstractionArchitectureRootCause {
  detector: "leakingAbstraction";
  moduleDir: string;
  facadeRelPath: RelPath;
  adoption: number;
  facadeImporterCount: number;
  deepImporterCount: number;
  violationCount: number;
  bypassCount: number;
  internalReachCount: number;
  /** Distinct violating sources, by path. */
  sources: RelPath[];
}

/** A file silently coupled to two or more partners, as one finding. */
export interface SilentCouplingArchitectureRootCause {
  detector: "silentCoupling";
  relPath: RelPath;
  /** Silent partners — the severity. */
  violationCount: number;
  maxStrength: number;
  /** Partners, strongest first. */
  partners: RelPath[];
}

/** A root cause's tier: the highest tier among its member violations (bd tea-rags-mcp-r8hme.53). */
export interface ArchitectureRootCauseImpactTierTag {
  tier?: ArchitectureViolationImpactTier;
}

export type ArchitectureRootCause = (
  | StableDependencyArchitectureRootCause
  | LeakingAbstractionArchitectureRootCause
  | SilentCouplingArchitectureRootCause
) &
  ArchitectureRootCauseImpactTierTag;

/**
 * Edges read but not judged, by the first reason that applied: file edges that
 * never became a component dependency, then component dependencies not judged.
 */
export interface StableDependenciesExclusionSummary {
  /** File edges from a file to itself. */
  selfEdges: number;
  /** File edges with an endpoint the codegraph walk never extracted. */
  unwalkedEndpoints: number;
  /** File edges inside one component. */
  intraComponent: number;
  /** File edges: a module facade re-exporting a nested module's facade — see `exclusionReasons.facadeAggregations`. */
  facadeAggregations: number;
  /** Component dependencies on a component nested inside the source — see `exclusionReasons.containment`. */
  containment: number;
  /** Component dependencies with an end whose Ca + Ce is below `minConnectionCount`. */
  lowConnectionCount: number;
  /** Component dependencies into or out of a pure re-export component — see `exclusionReasons.reexportShims`. */
  reexportShimEdges: number;
}

export interface StableDependenciesReportSummary {
  tolerance: number;
  /** Minimum component Ca + Ce for both ends of a judged dependency. */
  minConnectionCount: number;
  /** Every production file edge read. */
  edgeCount: number;
  componentCount: number;
  /** Components that are modules with a measured facade. */
  moduleComponentCount: number;
  /** Components that are plain directories. */
  directoryComponentCount: number;
  /** Component dependencies built from the file edges. */
  componentEdgeCount: number;
  /** In-scope component dependencies that survived every exclusion. */
  judgedEdgeCount: number;
  /** Total violations, before `limit`. */
  violationCount: number;
  /** Total root causes, before `limit`. */
  rootCauseCount: number;
  excluded: StableDependenciesExclusionSummary;
  /** Human-readable meaning of the exclusions a reader is most likely to question. */
  exclusionReasons: { facadeAggregations: string; containment: string; reexportShims: string };
  /** Components judged transparent as pure re-export shims, by path; present only when any. */
  reexportShimComponents?: string[];
  /**
   * File edges into a shim the taken names could not settle (no names
   * recorded, or a name only an alias explains), linked to every target behind
   * the shim file instead; present with `reexportShimComponents`.
   */
  reexportShimNameUnknownEdges?: number;
  /** Component dependencies none of whose file edges has a source matching `pathPattern`; present only when scoped. */
  outOfScopeEdgeCount?: number;
  /** The cut that named the composition tables `compositionTable` flags read (bd tea-rags-mcp-r8hme.52.17). */
  compositionTableCut?: CompositionTableCutSummary;
}

/**
 * The cut over the callWeight-0 files' distinct-component fan-out (bd
 * tea-rags-mcp-r8hme.52.17): each file's count − 1 tested against a geometric
 * null fitted to the population's mean excess, Benjamini–Hochberg at `q` over
 * the population. `none` = the population was too small for the mean to be a
 * fit — no file is flagged.
 */
export interface CompositionTableCutSummary {
  thresholdMethod: "geometricTailBH" | "none";
  /** The false-discovery rate BH ran at; under `geometricTailBH` only. */
  q?: number;
  /** The null's fitted mean of count − 1; under `geometricTailBH` only. */
  nullMean?: number;
  median: number;
  /** callWeight-0 files with at least one dependency onto another component — BH's family. */
  population: number;
  /** Files whose fan-out exceeds 1, the only p-values below 1; under `geometricTailBH` only. */
  testedCount?: number;
  /** Files flagged as composition tables. */
  fileCount: number;
}

/** Why a module's boundary is not judged by the leaking-abstraction detector. */
export type FacadeModuleExclusionReason = "facade-not-adopted" | "too-few-importers" | "language-enforced";

/**
 * A CHILD of an active module — the first path segment under the module on a
 * deep import's target — that the module's external importers reach directly
 * so far above the module's background deep-import rate that it is a measured
 * second surface, not a leak (bd tea-rags-mcp-r8hme.52.16). Internal-reach
 * edges into it are not violations; they are counted in
 * `excludedModules.deFactoSurfaceEdges`.
 */
export interface FacadeDeFactoSurface {
  moduleDir: string;
  /** First path segment under `moduleDir`: a directory or a file name. */
  child: string;
  /** d(S): distinct external importers with a deep edge into the child. */
  directImporterCount: number;
  /**
   * q: the module's deep-import rate with the child's own and every other
   * surface's exclusive importers left out, Jeffreys-smoothed (+½ / +1).
   */
  backgroundRate: number;
  /** P(X ≥ d), X ~ Bin(external importers, q); rejected by Benjamini–Hochberg over every child. */
  pValue: number;
}

/** One module and its facade adoption. */
export interface FacadeModuleSummary {
  moduleDir: string;
  /** Entry file; `null` for a Go package. */
  facadeRelPath: RelPath | null;
  externalImporterCount: number;
  facadeImporterCount: number;
  deepImporterCount: number;
  adoption: number;
}

export interface LeakingAbstractionReportSummary {
  /**
   * The adaptive adoption threshold: Otsu's split over the adoption of every
   * module with enough importers, or 0.5 under `majority`. Either way a
   * boundary is judged only when adoption is also STRICTLY above 0.5.
   */
  adoptionThreshold: number;
  /** `otsu` when the population allowed a split (≥ 8 modules, ≥ 2 distinct values), else `majority`. */
  adoptionThresholdMethod: "otsu" | "majority";
  /** η = σ²between / σ²total of the Otsu cut, 3 decimals; absent under `majority`. Near 1 = clean split. */
  adoptionSeparability?: number;
  /** Minimum distinct external importers for a boundary to be judged (3). */
  minExternalImporters: number;
  /** Every file edge read. */
  edgeCount: number;
  /** In-scope edges entering an active module from outside its parent directory component. */
  judgedEdgeCount: number;
  /** Total violations of both kinds (facade leaks + convention privacy), before `limit`. */
  violationCount: number;
  /** Total root causes (modules with a violation), before `limit`. */
  rootCauseCount: number;
  violationsByKind: { bypass: number; internalReach: number; conventionPrivacy: number };
  /** The convention-privacy half: method edges into non-public members of Python / Ruby. */
  conventionPrivacy: {
    /** Candidate method edges read (targets private / protected / `_`-named). */
    candidateEdgeCount: number;
    violationsByRule: { pythonUnderscore: number; rubySendPrivate: number };
  };
  /** Candidate modules: directories with an entry file, plus Go packages. */
  moduleCount: number;
  activeModuleCount: number;
  excludedModules: {
    facadeNotAdopted: number;
    tooFewImporters: number;
    languageEnforced: number;
    /**
     * Distinct module + importer pairs left out of the adoption denominators
     * and the violation candidates: the importer lies inside the module's
     * PARENT directory component — a parent holding an assembly barrel (an
     * entry file) of its own; a sibling or the parent's own assembly files,
     * internal by the two-seam model (bd tea-rags-mcp-yo3ue). Counts
     * consumers, not modules — unlike the three keys above.
     */
    intraParentConsumers: number;
    /**
     * Internal-reach edges into a measured de-facto surface child (see
     * `deFactoSurfaces`), not reported as violations. Counts edges.
     */
    deFactoSurfaceEdges: number;
    /**
     * Internal-reach edges into exactly the entry file of a directory that
     * declares its own entry inside the module — the inner module's facade
     * edges, not reported as violations of the outer one. Counts edges.
     */
    nestedEntryEdges: number;
  };
  /** Children measured as de-facto second surfaces of their module, lowest p first; capped at `limit`. */
  deFactoSurfaces: FacadeDeFactoSurface[];
  /** Human-readable meaning of each module exclusion. */
  exclusionReasons: Record<FacadeModuleExclusionReason, string>;
  /** The modules whose boundary is judged, by path; capped at `limit`. */
  activeModules: FacadeModuleSummary[];
  /** Modules excluded as `facade-not-adopted`, most importers first; capped at `limit`. */
  notAdoptedModules: FacadeModuleSummary[];
  /** Edges whose source did not match `pathPattern`; present only when scoped. */
  outOfScopeEdgeCount?: number;
}

/**
 * Development tooling (scripts, spikes, benchmarks, examples, fixtures) taken
 * out of the graph before any detector runs (bd tea-rags-mcp-r8hme.9). The
 * detectors' `edgeCount` counts the production graph.
 */
export interface NonProductionExclusionSummary {
  excludedFileCount: number;
  /** Edges with a non-production endpoint. */
  excludedEdgeCount: number;
  /** Human-readable meaning of the exclusion. */
  reason: string;
}

/**
 * Walked files the report left out as test support (bd tea-rags-mcp-89k7k.35.3):
 * every importer is a test file or other test support, and the file imports a
 * test-only dependency or other test support.
 */
export interface TestSupportExclusionSummary {
  excludedFileCount: number;
  /** Edges with a test-support endpoint, left after the non-production exclusion. */
  excludedEdgeCount: number;
  /** Distinct dependencies (packages, unwalked files) tests import and no production file does. */
  testOnlyDependencyCount: number;
  /**
   * Walked files nothing imports that import a dependency the manifests declare
   * for development only (bd tea-rags-mcp-r8hme.52.14) — stories, bundler
   * configs — counted in `excludedFileCount` with what only they reach.
   */
  developmentRootCount: number;
  /** Human-readable meaning of the exclusion. */
  reason: string;
}

/** Provenance of the co-change build silent coupling was judged over. */
export interface SilentCouplingBuildSummary {
  /** HEAD the history was read at. */
  head: string;
  /** Unix seconds. */
  builtAt: number;
  /** Unix seconds: the oldest commit the window admitted. */
  windowSince: number;
  commitCount: number;
  /** Commit bundles that survived the mass-change cut. */
  admittedBundleCount: number;
  /**
   * Author bursts holding an admitted commit — the unit every co-change count
   * uses (bd tea-rags-mcp-3vg0x). `null` = a build predating burst dedup.
   */
  admittedBurstCount: number | null;
  /** The adaptive mass-change cut: bigger bundles were dropped as noise. */
  maxFilesPerBundle: number;
  /** Support floor a stored pair needed. */
  minSupport: number;
  /** Partners kept per file. */
  maxPartnersPerFile: number;
  /**
   * Burst window W in minutes: one author identity's commits less than W apart
   * form one burst, inside which a file or a pair counts once. Derived from the
   * repository's history at build time; `null` = a build predating it.
   */
  burstWindowMinutes: number | null;
  /** `"estimated"` from the history, or `"fallback"` when it was too small; `null` = predates it. */
  burstWindowMethod: CochangeBurstWindowMethod | null;
}

/**
 * How a co-change detector chose which pairs to judge (bd
 * tea-rags-mcp-89k7k.1.14): a Poisson test of each pair's support against the
 * configuration null over the admitted bundles (λ = n_p·n_q·Qs/M²),
 * Benjamini–Hochberg at `q` over an a-priori family.
 */
export interface CochangeSignificanceSummary {
  method: "poissonConfigurationNull";
  /** `full` = every pair of files changed in ≥ 2 bundles; `query` = every such pair touching the diff. */
  family: "full" | "query";
  /** The false-discovery rate BH controls. */
  q: number;
  /** m — the a-priori family size, never the count of observed pairs. */
  familySize: number;
  /** Family pairs seen together at least once — the p-values below 1. */
  testedPairCount: number;
  /** Pairs BH rejects whose support reaches the minimum support. */
  admittedPairCount: number;
  /**
   * Review only: the diff's own commits (merge-base..HEAD) left the history,
   * so the change cannot confirm itself. `bundleCommitsAvailable: false` = the
   * co-change build predates per-bundle commit ids and nothing could be
   * excluded.
   */
  diffHistory?: { excludedBundleCount: number; bundleCommitsAvailable: boolean };
}

/**
 * How silent coupling decides that a shared neighbour explains a pair (bd
 * tea-rags-mcp-gj45h): per pair, the chance of sharing its least likely
 * neighbour given both files' import counts — a hypergeometric draw over the
 * corpus's import endpoints — under Benjamini–Hochberg over every tested pair.
 */
export interface SilentCouplingSharedNeighbourSignificanceSummary {
  method: "hypergeometricChance";
  /** The false-discovery rate BH controls — the co-change gate's. */
  q: number;
  /** m — strong, unlinked, in-scope pairs tested; a pair sharing no neighbour counts with p = 1. */
  testedPairCount: number;
  /** Pairs BH rejects: their shared neighbour is no chance overlap. */
  explainedPairCount: number;
}

export interface SilentCouplingReportSummary {
  /**
   * `false` when the codegraph has no co-change build yet (git trajectory off,
   * or no index run since the feature landed) — every count is then 0 and the
   * absence of violations says nothing.
   */
  built: boolean;
  build?: SilentCouplingBuildSummary;
  /** Every stored co-change pair read. */
  pairCount: number;
  /** Pairs that survived every exclusion — the population the threshold is drawn over. */
  candidateCount: number;
  /** Candidates whose strength clears the threshold, linked or not. */
  strongCount: number;
  /** Strong candidates the structural graph does link — coupling the code declares. */
  strongLinkedCount: number;
  /** Total violations (pairs), before `limit`. */
  violationCount: number;
  /**
   * Findings the pairs list as after grouping by shared endpoint (bd
   * tea-rags-mcp-89k7k.1.14), before `limit`: groups plus ungrouped pairs.
   * `limit` caps these, not pairs.
   */
  groupedFindingCount: number;
  /** Total root causes (files with ≥ 2 silent partners), before `limit`. */
  rootCauseCount: number;
  /**
   * Otsu's split over candidate strengths, or 0.5 under `majority`; either way
   * a pair is strong only when its strength is also STRICTLY above 0.5.
   */
  strengthThreshold: number;
  /** `otsu` when the population allowed a split (≥ 8 candidates, ≥ 2 distinct values), else `majority`. */
  strengthThresholdMethod: "otsu" | "majority";
  /** η of the Otsu cut, 3 decimals; absent under `majority`. */
  strengthSeparability?: number;
  /**
   * The shared-neighbour explanation gate (bd tea-rags-mcp-gj45h); absent
   * when no dependency edges were read, and then no pair is explained.
   */
  sharedNeighbourSignificance?: SilentCouplingSharedNeighbourSignificanceSummary;
  /**
   * The pair admission gate (bd tea-rags-mcp-89k7k.1.14); absent when the
   * co-change read carried no bundle membership to test against.
   */
  cochangeSignificance?: CochangeSignificanceSummary;
  /** Pairs read but not judged, by the first reason that applied. */
  excluded: {
    testEndpoints: number;
    generatedEndpoints: number;
    documentationEndpoints: number;
    /** A package manifest, lockfile, version pin or `.claude-plugin/` `plugin.json`: version history, not coupling. */
    versionManifestEndpoints: number;
    /** Neither file is walked by the codegraph. */
    unwalkedEndpoints: number;
    /**
     * The co-change significance gate did not admit the pair
     * (`cochangeSignificance`): its support is what the configuration null
     * predicts from the two files' change counts, or it lies outside the
     * tested family.
     */
    notSignificant: number;
    /**
     * Strong unlinked in-scope pairs one side's import of the other resolves
     * through — a re-export/facade chain of module entry files (bd
     * tea-rags-mcp-89k7k.27): adopted consumption through a barrel, not
     * hidden coupling. No per-pair record — the count is the record.
     */
    explainedByFacadeChain: number;
    /** Strong unlinked in-scope pairs a specific shared neighbour explains — see `exclusionReasons`. */
    explainedBySharedNeighbour: number;
  };
  /** Present only when a pair was explained. */
  exclusionReasons?: { explainedBySharedNeighbour: string };
  /** The explained pairs, strongest first, capped at `limit`, each with `evidence.explainedBy`; present only when any. */
  explainedPairs?: SilentCouplingArchitectureViolation[];
  /** Strong unlinked pairs with neither file matching `pathPattern`; present only when scoped. */
  outOfScopePairCount?: number;
}

/**
 * One component whose files cluster into two or more co-change groups (bd
 * tea-rags-mcp-c3v6o): history votes for a finer cut than the partition makes.
 */
export interface SplitMergeSplitCandidate {
  component: string;
  /** Co-change clusters the component's admitted internal pairs form. */
  clusters: number;
  /** Largest cluster's share of the component's admitted co-change weight, 3 decimals. */
  largestWeightShare: number;
  /** Per cluster its exemplar files (≤ 8 each, code-point order), heaviest cluster first. */
  files: readonly (readonly RelPath[])[];
}

/**
 * Two components whose admitted bundles overlap strongly enough that they
 * change as one unit: history votes for a coarser cut than the partition makes.
 */
export interface SplitMergeMergeCandidate {
  componentA: string;
  componentB: string;
  /** Admitted change bundles (commits, or author sessions) touching both components. */
  support: number;
  /**
   * The larger direction's 95% Wilson lower bound on support / changes —
   * `cochangeStrength` over the synthetic component edge, 3 decimals. The severity.
   */
  strength: number;
  /** Admitted bundles touching componentA. */
  changesA: number;
  /** Admitted bundles touching componentB. */
  changesB: number;
}

/** The verdicts over the report's component partition, with their one threshold. */
export interface SplitMergeVerdictsSummary {
  /** Worst first: most clusters, then smallest largest-cluster share, then path. */
  splitCandidates: SplitMergeSplitCandidate[];
  /** Strongest first: strength, then support, then paths. */
  mergeCandidates: SplitMergeMergeCandidate[];
  /**
   * The majority-floored Otsu cut over every judged strength — internal pair
   * strengths and component-pair strengths in ONE population (one history,
   * one draw); 0.5 under `majority`.
   */
  threshold: number;
  thresholdMethod: "otsu" | "majority";
  /** Stored pairs read but not judged, by the first reason that applied. */
  excluded: {
    /** A pair endpoint no component of the partition holds. */
    unpartitionedEndpoints: number;
    /** Endpoints in different components — MERGE's question is answered from bundles, not pairs. */
    crossComponentPairs: number;
  };
}

/** Why a `splitMerge` block is not built: which substrate was absent. */
export type SplitMergeAbsentReason =
  /** No co-change build at all (git history off, or none since the feature landed). */
  | "noCochangeBuild"
  /** A build exists but persisted no bundle membership (pre-042 index, or nothing admitted). */
  | "noBundleMembership";

/**
 * The split/merge block (bd tea-rags-mcp-c3v6o), beside `silentCoupling` in
 * the summary: component partition vs the partition history votes for, judged
 * over the same temporal co-change sub-graph.
 */
export interface SplitMergeReportSummary {
  /**
   * `false` when no co-change build exists or the build persisted no bundle
   * membership — absence of verdicts, never zeros posing as clean ones.
   */
  built: boolean;
  /** Present only when not built: which substrate was absent. */
  reason?: SplitMergeAbsentReason;
  /** HEAD the co-change build read; present whenever a build exists. */
  head?: string;
  /** Unix seconds of the build; present whenever a build exists. */
  builtAt?: number;
  /** Present when built. */
  verdicts?: SplitMergeVerdictsSummary;
}

/**
 * Why a `changeReasons` view is not built: the split/merge reasons, plus a
 * build that predates the bundles' task ids (migration 045).
 */
export type ChangeReasonsAbsentReason = SplitMergeAbsentReason | "noTaskIdRecord";

/**
 * The change-reasons VIEW (bd tea-rags-mcp-psh3j), present only when the
 * request carried `changeReasons`: per component, the distinct domains of the
 * tickets that changed it — a ticket's domain is the dominant component of
 * every file its commits touched, the measured component excluded from the
 * vote. Read off the co-change build's admitted commits (its window, its
 * per-commit file cap), over the report's own component partition.
 */
export interface ArchitectureChangeReasonsReport {
  /** `false` when the co-change substrate is absent — no reasons, never zeros posing as single-reason modules. */
  built: boolean;
  /** Present only when not built: which substrate was absent. */
  reason?: ChangeReasonsAbsentReason;
  /** HEAD the co-change build read; present whenever a build exists. */
  head?: string;
  /** Unix seconds of the build; present whenever a build exists. */
  builtAt?: number;
  /** Present when built: `false` = the repo's ticket discipline is too thin to read domains from. */
  available?: boolean;
  /** Present when built but unavailable. */
  unavailable?: ChangeReasonsUnavailable;
  /** Present when available: share of the admitted commits naming a task id. */
  taskIdCommitShare?: number;
  /** Present when available: components with at least one commit, before `limit`. */
  moduleCount?: number;
  /** Present when available: most distinct reasons first, capped by `limit`. */
  modules?: ModuleChangeReasons[];
}

/** Why a `shotgunSurgery` block is not built — the split/merge block's reasons: the same substrate. */
export type ShotgunSurgeryAbsentReason = SplitMergeAbsentReason;

/**
 * One recurring wide spread (bd tea-rags-mcp-r8hme.50): the changes (author
 * bursts) that touched every one of `components`, beyond what the
 * component-level configuration null predicts, with no structural link
 * joining all of them. Silent coupling's N-way sibling — a pair finding is
 * file-level, a merge candidate is two components; this is one change's
 * fan-out.
 */
export interface ShotgunSurgeryArchitectureViolation {
  detector: "shotgunSurgery";
  /** The spread's components, code-point order. */
  components: string[];
  subject: string;
  evidence: {
    /** Distinct logical changes that held the whole spread (changes sharing a burst once). */
    support: number;
    /** Σ over those changes of their specificity weight (1 up to the typical width T, C(T, m) / C(w, m) beyond), 3 decimals. */
    weightedSupport: number;
    /** E[weightedSupport] under component independence (burst degrees + change widths), 3 decimals. */
    expectedSupport: number;
    /**
     * Wilson lower bound of support over the least- / most-changed component's
     * changes (larger), 3 decimals. Reads COHESION — highest for members that
     * never change outside the spread — so it is not severity.
     */
    strength: number;
    /**
     * The list's order: −log10 p − log10 C(n₂, m), p the gate's tail bound for
     * this spread at its own width m, n₂ the components changed in ≥ 2 bursts.
     * The spread's surprise after paying for every set of its width; higher
     * first, 3 decimals.
     */
    familyEvidence: number;
    /** Bursts touching each component, aligned with `components`. */
    componentChanges: number[];
    /** Structurally connected groups (dependency or specific shared neighbour), largest first; always ≥ 2. */
    islands: string[][];
    /** Per component (aligned) the file the supporting commits touched most. */
    exemplarFiles: RelPath[];
    /**
     * Per component (aligned) the files the supporting changes touched there,
     * most-touched first (≤ 5) — what an agent explaining the spread reads
     * (`find_symbol`) and searches across (`find_similar` pathPattern).
     */
    carrierFiles: RelPath[][];
    /** Commits that held the spread, one per supporting burst, most recent first (≤ 5). */
    sampleCommits: string[];
    /**
     * The logical change behind each sample commit (aligned): every commit of
     * the burst's change that held the spread — commits joined by a shared
     * task id, a common edited file or a file dependency edge (bd
     * tea-rags-mcp-09c4m) — most recent first.
     */
    sampleChanges: string[][];
    /**
     * Findings this one contains, absorbed into it rather than reported beside
     * it (bd tea-rags-mcp-k556p): components, support (≥ this finding's — every
     * change holding it holds them) and family evidence (3 decimals), most
     * surprising first. Absent when none nests.
     */
    nested?: { components: string[]; support: number; familyEvidence: number }[];
    /** `find_co_changed` over the exemplar files — the file-level partners behind the spread. */
    drillDown: SilentCouplingGroupDrillDown;
  };
}

/** The shotgun-surgery block (bd tea-rags-mcp-r8hme.50), beside `splitMerge` in the summary. */
export interface ShotgunSurgeryReportSummary {
  /** `false` = no co-change build or no persisted bundle membership — absence of verdicts, not clean. */
  built: boolean;
  /** Present only when not built. */
  reason?: ShotgunSurgeryAbsentReason;
  head?: string;
  builtAt?: number;
  /** Author bursts touching ≥ 1 partitioned component through a non-mechanical commit — the null's degree unit (n_c, burst widths). */
  burstCount?: number;
  /** Commits tested for per-file line-count uniformity (the BH family). Absent = line counts not recorded (pre-migration index), not "no sweeps". */
  mechanicalTestedCount?: number;
  /** Commits called mechanical (sweeps), left out of the whole history. Absent = line counts not recorded. */
  mechanicalCommitCount?: number;
  /** Bundles the co-change build called identifier rename sweeps (bd tea-rags-mcp-v2525), left out of the history like mechanical commits. Absent = not assessed (a build predating migration 052). */
  renameSweepCommitCount?: number;
  /** Non-mechanical wide commit pairs sharing ≥ 3 components — the echo test's BH family. Absent = line counts not recorded. */
  echoCandidatePairCount?: number;
  /** Echo pairs (a revert / flag removal and its original) joined into one logical change. Absent = line counts not recorded. */
  echoPairCount?: number;
  /** Non-mechanical wide commit pairs sharing ≥ 3 components — the lifecycle test's BH family (equals `echoCandidatePairCount`). Absent = line counts or commit timestamps not recorded. */
  lifecycleCandidatePairCount?: number;
  /** Lifecycle pairs (the newer commit exactly retires lines the older added) joined into one logical change. Absent = line counts or commit timestamps not recorded. */
  lifecyclePairCount?: number;
  /** Wide units an all-negative change of their file count could reject — the retirement test's BH family. Absent = line counts or commit timestamps not recorded. */
  retirementTestedCount?: number;
  /** Changes called retiring (net-negative files beyond the corpus rate: flag removals, dead-code deletions). Absent = line counts or commit timestamps not recorded. */
  retirementUnitCount?: number;
  /** Spreads left below the minimum support once retiring changes newer than another support were discounted — neither violations nor explained. Absent = line counts or commit timestamps not recorded. */
  retiredSpreadCount?: number;
  /** Logical changes' component sets (commits joined by a non-umbrella task id across bursts; identical sets sharing a burst once) — the width model's population. */
  unitCount?: number;
  /** Tukey fence over log2 of each task id's breadth (distinct ids on its commits): an id above it is an umbrella and joins nothing. */
  umbrellaTaskIdCut?: number;
  /** Task ids above `umbrellaTaskIdCut`. */
  umbrellaTaskIdCount?: number;
  /** T: Tukey fence over the units' widths — a change up to T components weighs 1, a wider one C(T, m) / C(w, m). */
  typicalChangeWidth?: number;
  /** Per-commit sets spanning ≥ `widthThreshold` components. */
  wideUnitCount?: number;
  /** k: the narrowest spread judged — Otsu over per-commit widths, never below 3. */
  widthThreshold?: number;
  widthThresholdMethod?: "otsu" | "floor";
  /** η of the width split, 3 decimals; absent when no split was tried. */
  widthSeparability?: number;
  /** k-sets (exactly k components) wide commits of ≥ 2 bursts held whole — the tested sets. */
  candidateSetCount?: number;
  /** BH family C(n, k): every set of exactly k components among the n changed in ≥ 2 bursts. */
  familySize?: number;
  q?: number;
  /** k-sets BH rejected at q. */
  admittedSetCount?: number;
  /** Maximal spreads the admitted k-sets merge into (k-sets held by the same commits are one spread). */
  spreadCount?: number;
  /** Spreads one structural island explains. */
  explainedCount?: number;
  /** Explained spreads only a dependency chain a → x → b joins, x a component a genuine supporting change touched — findings without that join. Part of `explainedCount`. */
  chainExplainedCount?: number;
  /** Unexplained spreads, before `limit` — maximal ones only. */
  violationCount?: number;
  /** Unexplained spreads nested in another finding and absorbed into its `evidence.nested`; not in `violationCount`. */
  nestedFindingCount?: number;
  /** Otsu cut on shared-neighbour weight ln(N / fanIn) over the component graph, 3 decimals. */
  sharedNeighbourThreshold?: number;
  /** `none` = no Otsu cut was drawn; only direct dependencies explain. */
  sharedNeighbourThresholdMethod?: "otsu" | "none";
  /** Unexplained spreads with no exemplar file matching `pathPattern`; present only when scoped. */
  outOfScopeSetCount?: number;
}

/**
 * How the volatility cut on the zone of pain was drawn — ONE shape for the
 * detector that draws it (the domain's `MainSequenceVolatilitySummary` is this
 * type) and the report that shows it (bd tea-rags-mcp-r8hme.44). The detector
 * carries full precision; the report rounds the numbers to 3 decimals.
 */
export interface MainSequenceVolatilityCut {
  threshold: number;
  /** `otsu` = Otsu's split over judged components' log volatilities (cut reported back on the reading's scale), floored at `fileMedian`; `fileMedian` = the floor alone (too few components). */
  thresholdMethod: "otsu" | "fileMedian";
  /** η of the Otsu cut; absent under `fileMedian`. */
  separability?: number;
  /** Median reading over the judged graph's files — a volatile component's mean must be strictly above it. */
  fileMedian: number;
  /** Judged components with a measured file — the population the cut is drawn over. */
  measuredComponentCount: number;
}

/** The volatility cut as the report shows it: the cut, numbers at 3 decimals, plus the per-file reading it averaged. */
export interface MainSequenceVolatilityReportSummary extends MainSequenceVolatilityCut {
  /** The per-file reading a component's volatility averages. */
  signal: "git.file.commitCount";
}

export interface MainSequenceReportSummary {
  /** Components that survived every exclusion. */
  judgedComponentCount: number;
  /** Total violations, before `limit`. */
  violationCount: number;
  painCount: number;
  uselessnessCount: number;
  /** Mean D over judged components, 3 decimals; 0 when none is judged. */
  meanDistance: number;
  /** Otsu's split over judged distances, or the 0.5 floor under `majority`; D must also be STRICTLY above 0.5. */
  distanceThreshold: number;
  /** `otsu` when the population allowed a split (≥ 8 judged, ≥ 2 distinct distances), else `majority`. */
  distanceThresholdMethod: "otsu" | "majority";
  /** η of the Otsu cut, 3 decimals; absent under `majority`. */
  distanceSeparability?: number;
  /** Ca + Ce floor, the Stable Dependencies one. */
  minConnectionCount: number;
  /** Abstract + concrete type floor A is read from. */
  minTypeCount: number;
  /** Abstract share of every measured type per language, 3 decimals — what `unobservableAbstractness` is judged against. */
  abstractTypeShareByLanguage: Record<string, number>;
  /** Components read but not judged, by the first reason that applied. */
  excluded: {
    lowConnectionCount: number;
    /** No file carries a type census — the index predates it; a codegraph recompute fills it. */
    unmeasured: number;
    fewTypes: number;
    /** See `exclusionReasons.unobservableAbstractness`. */
    unobservableAbstractness: number;
    /**
     * Judged and past the distance cut in the zone of pain, but calm — see
     * `exclusionReasons.stableConcreteCalm`. 0 when `volatility` is absent.
     */
    stableConcreteCalm: number;
  };
  /** Human-readable meaning of the exclusions a reader is most likely to question. */
  exclusionReasons: { unobservableAbstractness: string; stableConcreteCalm: string };
  /**
   * The volatility gate on the zone of pain (bd tea-rags-mcp-r8hme.14); absent
   * when it did not run — no git trajectory data, or nothing in the zone of pain.
   */
  volatility?: MainSequenceVolatilityReportSummary;
  /** Judged components with no file matching `pathPattern`; present only when scoped. */
  outOfScopeComponentCount?: number;
}

/** One axis cut of the hub verdict, on the count scale. */
export interface HubLikeDependencyAxisCutSummary {
  /** The cut a count had to reach, 3 decimals — the Otsu cut under `otsu`, the median under `median`. */
  threshold: number;
  /**
   * `otsu` = Otsu's split over the judged components' log(1 + count), reported
   * back on the count scale, a count also strictly above `median`; `median` =
   * the floor alone (too few judged components, or a split not bimodal enough).
   */
  thresholdMethod: "otsu" | "median";
  /** η of the Otsu cut, 3 decimals — evidence under `otsu`, rejection evidence under `median`; absent when none was computed. */
  separability?: number;
  /** Median count over the judged components — a hub's count must be strictly above it. */
  median: number;
}

export interface HubLikeDependencyReportSummary {
  componentCount: number;
  /** Components at or above `minConnectionCount` — the population both cuts are drawn over. */
  judgedComponentCount: number;
  /** Total violations, before `limit`. */
  violationCount: number;
  /** Ca + Ce floor, the Stable Dependencies one. */
  minConnectionCount: number;
  /** The cut on Ca. */
  afferent: HubLikeDependencyAxisCutSummary;
  /** The cut on Ce. */
  efferent: HubLikeDependencyAxisCutSummary;
  excluded: {
    /** Ca + Ce below `minConnectionCount`: too few edges to call the component busy on either side. */
    lowConnectionCount: number;
    /** Cleared both cuts but lopsided — |Ca − Ce| / (Ca + Ce) at or above Arcan's 1/4, an SDP / main-sequence end, not a hub. */
    imbalanced: number;
  };
  /** The per-file reading `evidence.churn` averages; present only when churn was attached. */
  churnSignal?: "git.file.commitCount";
  /** Judged components with no file matching `pathPattern`; present only when scoped. */
  outOfScopeComponentCount?: number;
  /** The cut that named the composition tables `compositionTable` flags read (bd tea-rags-mcp-r8hme.52.17). */
  compositionTableCut?: CompositionTableCutSummary;
}

/** One visibility axis's cut: Otsu over the per-file counts when bimodal, the median otherwise. */
export interface PropagationCostVisibilityCutSummary {
  method: "otsu" | "majority";
  /** High on this axis = visibility ≥ threshold AND strictly above the median. */
  threshold: number;
  /** η of the Otsu split, when one was computed. */
  separability?: number;
}

export interface PropagationCostComponentSummary {
  component: string;
  fileCount: number;
  /** Closure density of the component's own induced sub-graph. */
  propagationCost: number;
  /** Mean share of the whole system a change to one of its files can reach. */
  meanReach: number;
  coreFileCount: number;
}

/**
 * MacCormack's propagation cost and the Baldwin–MacCormack core-periphery
 * reading of the judged file graph (bd tea-rags-mcp-r8hme.49) — an aggregate,
 * not a violation family.
 */
export interface PropagationCostReportSummary {
  fileCount: number;
  edgeCount: number;
  /** Reachable (reflexive) file pairs / N² — the mean share of the system one change can reach. */
  propagationCost: number;
  /** Largest dependency cycle, in files. */
  largestCycleSize: number;
  corePeriphery: {
    /**
     * `indeterminate` when either visibility cut fell back to its median floor
     * (no evidence of a split either way); otherwise `corePeriphery` when a
     * cyclic core exists, `hierarchical` when none does.
     */
    shape: "corePeriphery" | "hierarchical" | "indeterminate";
    coreShare: number;
    counts: { core: number; shared: number; control: number; peripheral: number };
    /** High fan-in AND fan-out but in no cycle — a hierarchy's waist, not core. */
    acyclicHighVisibilityFileCount: number;
    visibilityFanIn: PropagationCostVisibilityCutSummary;
    visibilityFanOut: PropagationCostVisibilityCutSummary;
  };
  /** Components in the report's one component partition, before `limit`. */
  componentCount: number;
  /** Top components by `meanReach`, capped at `limit`. */
  components: PropagationCostComponentSummary[];
}

/** Violations per impact tier, over the detector's FULL list (before `limit`). */
export interface ArchitectureViolationImpactTierCounts {
  structural: number;
  active: number;
  critical: number;
}

/**
 * The reach cut CRITICAL compares against: per file, the share of the judged
 * graph's other files that transitively depend on it; Otsu over those
 * per-file counts (the propagation-cost visibility fan-in population), floored
 * at their median. `majority` = the median floor alone (too few files, or no
 * bimodal split) — no evidence of a high-reach class, reported as such.
 */
export interface ArchitectureViolationReachCutSummary {
  signal: "transitiveDependentShare";
  method: "otsu" | "majority";
  /** A source reaches above the cut at share ≥ threshold AND strictly above the median (3 decimals). */
  threshold: number;
  /** η of the Otsu split, when one was computed. */
  separability?: number;
  /** Files the cut is drawn over. */
  fileCount: number;
}

/** The detectors the tiers do not apply to, and why. */
export interface ArchitectureViolationImpactTierNotApplicable {
  detectors: string[];
  reason: string;
}

/**
 * Impact tiers (bd tea-rags-mcp-r8hme.53). `built: false` when the codegraph
 * holds no co-change bundle history: no violation carries a tier then — an
 * absent tier is no evidence of `structural`.
 */
export type ArchitectureViolationImpactTierReportSummary =
  | { built: false; reason: "noCochangeHistory"; notApplicable: ArchitectureViolationImpactTierNotApplicable }
  | {
      built: true;
      /** The co-change gate ACTIVE reads: the full family, as silent coupling judges it. */
      cochangeSignificance: CochangeSignificanceSummary;
      reachCut: ArchitectureViolationReachCutSummary;
      byDetector: {
        stableDependencies: ArchitectureViolationImpactTierCounts;
        leakingAbstraction: ArchitectureViolationImpactTierCounts;
        /** backEdge, knot (its feedback-arc set) and abstractionBypass findings. */
        layering: ArchitectureViolationImpactTierCounts;
        /** Present only when the request asked for norms. */
        norms?: ArchitectureViolationImpactTierCounts;
        /** Present only when the project declares boundaries. */
        declaredBoundaries?: ArchitectureViolationImpactTierCounts;
      };
      notApplicable: ArchitectureViolationImpactTierNotApplicable;
    };

/**
 * The declared-boundaries block. `built: false` = nothing was judged, `reason`
 * says why: the yml is invalid, or the detector was asked for by name and no
 * boundaries are declared. Each list is capped at `limit`; its `…Count` is the
 * total. Domain mode judges the whole graph too: `domain`, like `pathPattern`,
 * narrows only which sources' violations are listed, and every other field
 * describes the whole graph.
 */
export type DeclaredBoundariesReportSummary =
  | { built: false; reason: string }
  | {
      built: true;
      /** Declared layers, over all rule sets. */
      layerCount: number;
      /** Edges with import evidence whose two ends a layer owns. */
      judgedEdgeCount: number;
      /** Violations (layer pairs, not file edges). */
      violationCount: number;
      /** With `pathPattern` or `domain`: forbidden file edges whose source they left out. */
      outOfScopeForbiddenEdgeCount?: number;
      exceptedEdgeCount: number;
      exceptedEdges: { edge: ArchitectureFileEdgeEndpoints; reason: string }[];
      /** Exceptions no judged edge needed. */
      staleExceptionCount: number;
      staleExceptions: { ruleSource: string; from: string; to: string; reason: string }[];
      /** Permissions no judged edge uses. */
      unusedPermissionCount: number;
      unusedPermissions: { ruleSource: string; layer: string; permission: string }[];
      /** Layers that may reach each other through the declared permissions. */
      permissionCycleCount: number;
      permissionCycles: { ruleSource: string; layers: string[] }[];
      /** Files no rule set owns — never judged. */
      unassigned: {
        fileCount: number;
        /** All directories holding such files. */
        topDirectoriesCount: number;
        /** The largest of them; `fileCount` minus these counts is what the rest hold. */
        topDirectories: { directory: string; fileCount: number }[];
      };
      /** Edges without import evidence, per source language; `modelOrigin` = residual-model edges. */
      notJudged: { withoutImportText: Record<string, number>; modelOrigin: number };
      /** `notJudged` = languages with a layer-owned file and no edge out of its files carrying import evidence, edgeless included. */
      languages: { judged: string[]; notJudged: string[] };
    };

export interface ArchitectureReportSummary {
  nonProduction: NonProductionExclusionSummary;
  testSupport: TestSupportExclusionSummary;
  impactTiers: ArchitectureViolationImpactTierReportSummary;
  stableDependencies: StableDependenciesReportSummary;
  leakingAbstraction: LeakingAbstractionReportSummary;
  silentCoupling: SilentCouplingReportSummary;
  splitMerge: SplitMergeReportSummary;
  shotgunSurgery: ShotgunSurgeryReportSummary;
  mainSequence: MainSequenceReportSummary;
  hubLikeDependency: HubLikeDependencyReportSummary;
  propagationCost: PropagationCostReportSummary;
  layering: LayeringReportSummary;
  /** Present only when boundaries are declared, or the detector is asked for by name. */
  declaredBoundaries?: DeclaredBoundariesReportSummary;
}

/**
 * One edge crossing a domain's border (bd tea-rags-mcp-xb669.1), aggregated
 * per (inner component, external component) with call weights summed.
 */
export interface ArchitectureDomainBoundaryEdge {
  /** The domain component the edge leaves from (boundary-out). */
  innerComponent: string;
  /** The whole-graph component the edge enters on the outside (boundary-out). */
  externalComponent: string;
  /** The external component's level on the WHOLE-graph stack: 0 = foundation. */
  externalLevel: number;
  /** Confidence-weighted resolved calls carried by the aggregated file edges. */
  callWeight: number;
}

/**
 * The domain-mode block (bd tea-rags-mcp-xb669.1), present only when the
 * request carried `domain`: the domain's own layering counts (the same ones
 * `summary.layering` reports) plus its border against the rest of the system.
 */
export interface ArchitectureDomainReport {
  /** The requested domain root, echoed. */
  path: string;
  /** Components of the domain-internal partition. */
  componentCount: number;
  /** Levels of the domain-internal stack, 0-based. */
  levelCount: number;
  /** By call weight, heaviest first. */
  boundaryOut: ArchitectureDomainBoundaryEdge[];
  /** By call weight, heaviest first. */
  boundaryIn: ArchitectureDomainBoundaryEdge[];
}

/**
 * One ledger's direction test (bd tea-rags-mcp-xb669.8): per unordered role
 * pair {A, B}, A ≠ B, localities pooled, the exact two-sided sign test of
 * n(A→B) against n(B→A) at p = ½, Benjamini–Hochberg at q over the pairs —
 * the co-change pair gate's q.
 */
export interface ArchitectureNormsSignificance {
  method: "directionInversion";
  q: number;
  /** m — role pairs holding at least one edge either way, same-role pairs aside. */
  familySize: number;
  /** Pairs BH rejects: each has an established direction. */
  significantPairCount: number;
  /** Of those, pairs no edge runs against — a direction, but no MISFIT. */
  oneWayPairCount: number;
}

/** The direction a role pair significantly holds — the one a MISFIT runs against. */
export interface ArchitectureNormEstablishedDirection {
  roleSrc: string;
  roleDst: string;
  /** Edges along it, localities pooled. */
  support: number;
}

/** One edge against its role pair's established direction, with the evidence that makes it one. */
export interface ArchitectureNormFinding {
  kind: "misfit";
  /** The language family whose ledger judged the edge (bd tea-rags-mcp-xb669.7). */
  family: string;
  sourceRelPath: RelPath;
  targetRelPath: RelPath;
  roleSrc: string;
  roleDst: string;
  locality: "sameDirectory" | "sameDomain" | "crossDomain";
  callWeight: number;
  /** Edges roleSrc → roleDst, localities pooled — the minority side. */
  pairSupport: number;
  /** The pair's two-sided sign-test p, 3 significant digits. */
  pValue: number;
  establishedDirection: ArchitectureNormEstablishedDirection;
}

/**
 * The dependency-norms view (bd tea-rags-mcp-rpx0v), present only when the
 * request carried `norms`: the project's empirical ledgers per
 * (roleSrc, roleDst, locality) and a MISFIT for every edge between
 * strongly-typed files that runs against its role pair's established
 * direction.
 */
export interface ArchitectureNormsReport {
  summary: {
    roleFileCount: number;
    weakRoleFileCount: number;
    /**
     * Of `weakRoleFileCount`, files whose primary type only shapes the I/O of
     * the function the file is named for (`useXParams`, `XProps`) — bd
     * tea-rags-mcp-xb669.6.
     */
    ioShapeRoleFileCount: number;
    untypedFileCount: number;
    typedEdgeCount: number;
    judgedEdgeCount: number;
    violationCount: number;
    pairCount: number;
    /**
     * Findings the request's `pathPattern` scoped out by source — present only
     * when the request carried one (bd tea-rags-mcp-mv8yv).
     */
    outOfScopeFindingCount?: number;
    /**
     * `crossLanguageEdgeCount`: typed edges between two language families — no ledger judges them.
     * `inheritanceEdgeCount`: typed edges from a file whose primary type subclasses the target's
     * primary type (an STI subclass reaching its base record) — "is-a", no role edge: never
     * judged, never precedent (bd tea-rags-mcp-ptkwf).
     * `constantReferenceEdgeCount`: typed edges whose only evidence is a constant nested in the
     * target's primary type (`BaseAdapter::RateLimitError`) — no role edge (bd tea-rags-mcp-xb669.6).
     * `uncalledEdgeCount`: typed edges carrying no resolved call (`callWeight` 0) — the source
     * names the target but never runs its logic, so never a finding; still ledger precedent
     * (bd tea-rags-mcp-4vj2u). `frameworkRoutedEdgeCount`: typed edges whose every call went through
     * a framework interface (`Worker.perform_async` routed to `#perform`) — same treatment.
     * `displacedRoleEdgeCount`: typed edges touching a role read where it does not live (outside
     * its conventional directories, or of a call shape its home lacks) — same treatment.
     */
    excluded: {
      crossLanguageEdgeCount: number;
      inheritanceEdgeCount: number;
      constantReferenceEdgeCount: number;
      uncalledEdgeCount: number;
      frameworkRoutedEdgeCount: number;
      displacedRoleEdgeCount: number;
    };
  };
  /**
   * One ledger per language family (bd tea-rags-mcp-xb669.7), each with its
   * own direction test — role statistics never pool across languages.
   */
  ledgers: { family: string; pairCount: number; significance: ArchitectureNormsSignificance }[];
  /** By weight, then by path. */
  findings: ArchitectureNormFinding[];
}

export interface GetArchitectureReportResponse {
  /**
   * Which working tree the report was judged for (bd tea-rags-mcp-xi2r9,
   * WTO-7) — the same marker the other graph tools carry.
   */
  workingTree?: WorkingTreeMarker;
  /**
   * The held judgement this answer was cut from (bd tea-rags-mcp-00309) —
   * pass it back with `offset` / `limit` to page without re-running the
   * detectors. Absent on a stale answer and when no graph was judged.
   */
  reportId?: string;
  /**
   * Set only when the request's `reportId` named no report the current tree
   * still matches (`reason: "reportStale"`); the report fields are then empty
   * — a fresh judgement is never mixed into old pages.
   */
  empty?: EmptyAnswerExplanation;
  /** The scope the report was judged under, echoed; absent = whole graph. */
  pathPattern?: string;
  summary: ArchitectureReportSummary;
  /**
   * Read these first. Per detector, `stableDependencies`, then
   * `leakingAbstraction`, then `silentCoupling`, each capped at `limit` and
   * ordered most violations first. `tier` = the highest tier among the root
   * cause's member violations.
   */
  rootCauses: ArchitectureRootCause[];
  /**
   * Per detector in the same order, then `mainSequence` (one finding per
   * component, no root cause), each capped at `limit`. Inside a family:
   * impact tier first (critical, active, structural, untiered), then
   * maintenance cost, costliest first — so a critical violation survives the
   * cap however cheap its files are.
   */
  violations: ArchitectureViolation[];
  /**
   * The layer map VIEW (bd tea-rags-mcp-r8hme.26), present only when the
   * request carried `layerMap` — levels per node, boundary edges with the
   * outside component's global level, move candidates.
   */
  layerMap?: ArchitectureLayerMap;
  /** The knot VIEW (bd tea-rags-mcp-r8hme.38), present only when the request carried `knotOf`. */
  knot?: ArchitectureKnotView;
  /** The domain-mode block (bd tea-rags-mcp-xb669.1), present only when the request carried `domain`. */
  domain?: ArchitectureDomainReport;
  /** The dependency-norms view (bd tea-rags-mcp-rpx0v), present only when the request carried `norms`. */
  norms?: ArchitectureNormsReport;
  /** The change-reasons view (bd tea-rags-mcp-psh3j), present only when the request carried `changeReasons`. */
  changeReasons?: ArchitectureChangeReasonsReport;
}

/**
 * One declarative op of a what-if restructuring (bd tea-rags-mcp-r8hme.21),
 * named against the report's CURRENT component partition: `move` relocates
 * files into an existing component, `merge` folds every later component into
 * the first, `split` carves file groups out of a component (an A5 split
 * candidate's `files` fit `groups` as is).
 *
 * Edge ops (bd tea-rags-mcp-cm9gt.1) model a code remedy that changes edges,
 * not file homes, on BASE paths: `addFile` adds a file that does not exist yet
 * (pinned to `component` when given, else derived from its path; one type,
 * abstract when `abstract` — an extracted interface — else concrete), `addEdge`
 * adds a file edge of call weight 1, `removeEdge` drops every edge of a file
 * pair. They move structural detectors only; co-change reads history.
 */
export type ArchitectureRestructureOp =
  | { move: { files: RelPath[]; toComponent: string } }
  | { merge: { components: string[] } }
  | { split: { component: string; groups: RelPath[][] } }
  | { addFile: { file: RelPath; component?: string; abstract?: boolean } }
  | { addEdge: { from: RelPath; to: RelPath } }
  | { removeEdge: { from: RelPath; to: RelPath } };

/** One op as compiled: how many files it relabels and the component(s) they land in. */
export interface ArchitectureRestructureCompiledOp {
  op: "move" | "merge" | "split" | "addFile" | "addEdge" | "removeEdge";
  /** 0 for edge ops — they never relabel. */
  relabelledFiles: number;
  /**
   * The receiving component; for a split, the new sibling components in group
   * order; for `addFile`, the component it names (`[]` when none is named —
   * the judge derives it from the path); `[]`
   * for `addEdge` / `removeEdge`.
   */
  components: string[];
  /** The file pair an `addEdge` / `removeEdge` names. */
  edge?: { from: RelPath; to: RelPath };
  /** The file an `addFile` adds. */
  file?: RelPath;
}
