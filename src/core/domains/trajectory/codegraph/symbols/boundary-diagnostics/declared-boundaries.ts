import type {
  BoundaryBreachKind,
  BoundaryEdge,
  BoundaryEdgeVerdict,
  BoundaryException,
  BoundaryPolicy,
  BoundaryRuleSet,
} from "../../../../../contracts/types/boundary-policy.js";
import type { FileDependencyEdge, FileDependencyGraph, RelPath } from "../../../../../contracts/types/codegraph.js";
import { compileBoundaryPolicy } from "../../../../../primitives/boundaries/index.js";
import { tarjanScc } from "../../../../../primitives/graph/index.js";
import { compilePathPatternMatcher } from "../../../../../primitives/paths/index.js";
import { compareCodePoints } from "./layer-graph.js";

/** How many directories `DeclaredBoundariesSummary.unassigned` lists. */
export const UNASSIGNED_DIRECTORY_LIMIT = 10;

/** `notJudged.withoutImportText` key of an edge whose source the walk never extracted. */
const UNWALKED_SOURCE_LANGUAGE = "unknown";

/** The edges between two layers that break one rule set in one way. */
export interface DeclaredBoundaryViolation {
  breach: BoundaryBreachKind;
  /** The yml whose rule the edges break. */
  ruleSource: string;
  sourceLayer: string;
  targetLayer: string;
  /**
   * By call weight descending, then path. These are the graph's own edges,
   * `typeOnly` included: a consumer that answers publicly strips the flag.
   */
  fileEdges: readonly FileDependencyEdge[];
}

export interface DeclaredBoundariesScope {
  /** Absent when `admitsSource` alone scoped the run. */
  sourcePathPattern?: string;
  /**
   * Forbidden file edges whose source is out of scope, which are therefore
   * missing from `violations`. Allowed, excepted and unjudged edges are not counted.
   */
  outOfScopeForbiddenEdgeCount: number;
}

/**
 * Everything here describes the whole graph, except that `sourcePathPattern`
 * narrows `violationCount` and adds `scope`. Entries about a declaration name
 * its yml in `ruleSource`, because rule sets may reuse layer names and globs.
 */
export interface DeclaredBoundariesSummary {
  /** Declared layers, over all rule sets. */
  layerCount: number;
  /** Edges with import evidence whose two ends a layer owns. */
  judgedEdgeCount: number;
  /** Reported violations (layer pairs, not file edges), after `sourcePathPattern`. */
  violationCount: number;
  /** By source, then target path. */
  exceptedEdges: readonly { edge: BoundaryEdge; reason: string }[];
  /**
   * Exceptions no judged edge needed: nothing matches them, the matching edge is
   * allowed anyway, or an earlier exception already covers it.
   */
  staleExceptions: readonly (BoundaryException & { ruleSource: string })[];
  /** `permission` is the layer `layer` may depend on, and by no judged edge does. */
  unusedPermissions: readonly { ruleSource: string; layer: string; permission: string }[];
  /** Layers that may reach each other through permissions, type-only ones included; each group sorted by name. */
  permissionCycles: readonly { ruleSource: string; layers: readonly string[] }[];
  /** Graph files no rule set owns, unwalked edge ends included; `directory` is "" for the repository root. */
  unassigned: {
    fileCount: number;
    /** All directories holding such files, those `topDirectories` leaves out included. */
    directoryCount: number;
    topDirectories: readonly { directory: string; fileCount: number }[];
  };
  /** Edges that carry no import evidence, whatever their layers. */
  notJudged: {
    /** Per language of the source file. Model edges are counted in `modelOrigin` instead. */
    withoutImportText: Readonly<Record<string, number>>;
    modelOrigin: number;
  };
  /**
   * `judged`: languages with a judged edge. `notJudged`: languages with a
   * layer-owned file and no edge out of its files carrying import evidence,
   * edgeless included. Any other language is in neither: no layer owns a file of
   * it, or its edges have evidence and no rule set judges any of them.
   */
  languages: { judged: readonly string[]; notJudged: readonly string[] };
  /** Present when `sourcePathPattern` or `admitsSource` scoped the run. */
  scope?: DeclaredBoundariesScope;
}

export interface DeclaredBoundariesOptions {
  /** `pathPattern` glob over the violating edge's source file. */
  sourcePathPattern?: string;
  /** A second condition on that source, for a scope a glob of the caller's string cannot express. */
  admitsSource?: (relPath: RelPath) => boolean;
}

export interface DeclaredBoundariesReport {
  violations: DeclaredBoundaryViolation[];
  summary: DeclaredBoundariesSummary;
}

/** What the judged edges needed of one rule set. */
interface BoundaryRuleSetUsage {
  recordEdge: (edge: BoundaryEdge) => void;
  staleExceptions: () => DeclaredBoundariesSummary["staleExceptions"];
  unusedPermissions: () => DeclaredBoundariesSummary["unusedPermissions"];
}

/**
 * Whether an import produced the edge — the only edges a declared boundary
 * judges, here and in the diff review. A call-derived edge (no import text) or
 * a model's guess may run through an interface into an implementation the
 * source never names, which is dependency inversion and not a breach.
 */
export function hasImportEvidence(edge: Pick<FileDependencyEdge, "origin"> & { importText?: string | null }): boolean {
  return edge.origin !== "model" && Boolean(edge.importText);
}

/**
 * The file edges a declared boundary policy forbids, grouped by rule set,
 * breach and layer pair, heaviest first. An edge without
 * {@link hasImportEvidence} uses no exception and no permission either.
 */
export function detectDeclaredBoundaryViolations(
  graph: FileDependencyGraph,
  policy: BoundaryPolicy,
  options: DeclaredBoundariesOptions = {},
): DeclaredBoundariesReport {
  const { judge } = compileBoundaryPolicy(policy);
  const { admitsSource, sourcePathPattern } = options;
  const matchesPattern = compilePathPatternMatcher(sourcePathPattern);
  const scope: DeclaredBoundariesScope | undefined =
    matchesPattern || admitsSource
      ? { ...(matchesPattern ? { sourcePathPattern } : {}), outOfScopeForbiddenEdgeCount: 0 }
      : undefined;
  const inScope = (relPath: RelPath): boolean =>
    (matchesPattern?.(relPath) ?? true) && (admitsSource?.(relPath) ?? true);
  const languageByFile = new Map(graph.files.map(({ relPath, language }) => [relPath, language]));
  const usages = policy.ruleSets.map(trackRuleSetUsage);

  const forbiddenEdges = new Map<string, DeclaredBoundaryViolation & { fileEdges: FileDependencyEdge[] }>();
  const exceptedEdges: { edge: BoundaryEdge; reason: string }[] = [];
  const withoutImportText = new Map<string, number>();
  const languagesWithEvidence = new Set<string>();
  const judgedLanguages = new Set<string>();
  let modelOrigin = 0;
  let judgedEdgeCount = 0;

  for (const fileEdge of graph.edges) {
    const language = languageByFile.get(fileEdge.sourceRelPath);
    if (!hasImportEvidence(fileEdge)) {
      if (fileEdge.origin === "model") modelOrigin++;
      else increment(withoutImportText, language ?? UNWALKED_SOURCE_LANGUAGE);
      continue;
    }
    if (language !== undefined) languagesWithEvidence.add(language);

    // The graph knows every edge's kind, so an absent flag means a runtime reference, not "unknown".
    const edge = {
      source: fileEdge.sourceRelPath,
      target: fileEdge.targetRelPath,
      typeOnly: fileEdge.typeOnly === true,
    };
    const verdict = judge(edge);
    if (verdict.kind === "unassigned") continue;
    judgedEdgeCount++;
    if (language !== undefined) judgedLanguages.add(language);
    for (const usage of usages) usage.recordEdge(edge);

    if (verdict.kind === "excepted") {
      exceptedEdges.push({ edge, reason: verdict.exception.reason });
    } else if (verdict.kind === "forbidden") {
      if (scope && !inScope(edge.source)) scope.outOfScopeForbiddenEdgeCount++;
      else addForbiddenEdge(forbiddenEdges, verdict, fileEdge);
    } else if (verdict.kind === "allowedTypeOnly") {
      throw new Error(`Boundary policy left ${edge.source} -> ${edge.target} undecided though its kind is known`);
    }
  }

  const violations = rankViolations([...forbiddenEdges.values()]);
  const isUnassigned = unassignedBy(judge);
  const ownedLanguages = ownedLanguagesOf(graph, isUnassigned);
  return {
    violations,
    summary: {
      layerCount: policy.ruleSets.reduce((count, { layers }) => count + layers.length, 0),
      judgedEdgeCount,
      violationCount: violations.length,
      exceptedEdges: exceptedEdges.sort(
        (a, b) => compareCodePoints(a.edge.source, b.edge.source) || compareCodePoints(a.edge.target, b.edge.target),
      ),
      staleExceptions: usages.flatMap((usage) => usage.staleExceptions()),
      unusedPermissions: usages.flatMap((usage) => usage.unusedPermissions()),
      permissionCycles: policy.ruleSets.flatMap(findPermissionCycles),
      unassigned: summarizeUnassignedFiles(graph, isUnassigned),
      notJudged: {
        withoutImportText: Object.fromEntries([...withoutImportText].sort(([a], [b]) => compareCodePoints(a, b))),
        modelOrigin,
      },
      languages: {
        judged: [...judgedLanguages].sort(compareCodePoints),
        notJudged: ownedLanguages.filter((language) => !languagesWithEvidence.has(language)),
      },
      ...(scope ? { scope } : {}),
    },
  };
}

/** The languages of the graph's files a layer of `policy` owns, sorted; empty when no layer owns a file. */
export function listLayerOwnedLanguages(graph: FileDependencyGraph, policy: BoundaryPolicy): string[] {
  return ownedLanguagesOf(graph, unassignedBy(compileBoundaryPolicy(policy).judge));
}

/** Those of `relPaths` a layer of `policy` owns. */
export function listLayerOwnedPaths(relPaths: readonly RelPath[], policy: BoundaryPolicy): RelPath[] {
  return relPaths.filter(compileLayerOwnership(policy));
}

/** Answers whether a layer of `policy` owns a file. */
export function compileLayerOwnership(policy: BoundaryPolicy): (relPath: RelPath) => boolean {
  const isUnassigned = unassignedBy(compileBoundaryPolicy(policy).judge);
  return (relPath) => !isUnassigned(relPath);
}

/** A file's edge with itself is allowed by every rule set that owns it, root included. */
function unassignedBy(judge: ReturnType<typeof compileBoundaryPolicy>["judge"]): (relPath: RelPath) => boolean {
  return (relPath) => judge({ source: relPath, target: relPath }).kind === "unassigned";
}

/** The graph holds walked code files only, so every language here is one that could be judged. */
function ownedLanguagesOf(graph: FileDependencyGraph, isUnassigned: (relPath: RelPath) => boolean): string[] {
  const owned = graph.files.filter(({ relPath }) => !isUnassigned(relPath)).map(({ language }) => language);
  return [...new Set(owned)].sort(compareCodePoints);
}

function addForbiddenEdge(
  forbiddenEdges: Map<string, DeclaredBoundaryViolation & { fileEdges: FileDependencyEdge[] }>,
  verdict: Extract<BoundaryEdgeVerdict, { kind: "forbidden" }>,
  fileEdge: FileDependencyEdge,
): void {
  const { breach, ruleSource, sourceLayer, targetLayer } = verdict;
  const key = JSON.stringify([ruleSource, breach, sourceLayer, targetLayer]);
  const violation = forbiddenEdges.get(key);
  if (violation) violation.fileEdges.push(fileEdge);
  else forbiddenEdges.set(key, { breach, ruleSource, sourceLayer, targetLayer, fileEdges: [fileEdge] });
}

/** By total call weight descending, then layer names, breach and rule source. */
function rankViolations(violations: readonly DeclaredBoundaryViolation[]): DeclaredBoundaryViolation[] {
  return violations
    .map((violation) => {
      // Sorted before summing: a float sum depends on its order, and the graph's order is not ours.
      const fileEdges = [...violation.fileEdges].sort(byCallWeight);
      const totalCallWeight = fileEdges.reduce((total, { callWeight }) => total + callWeight, 0);
      return { violation: { ...violation, fileEdges }, totalCallWeight };
    })
    .sort(
      (a, b) =>
        b.totalCallWeight - a.totalCallWeight ||
        compareCodePoints(a.violation.sourceLayer, b.violation.sourceLayer) ||
        compareCodePoints(a.violation.targetLayer, b.violation.targetLayer) ||
        compareCodePoints(a.violation.breach, b.violation.breach) ||
        compareCodePoints(a.violation.ruleSource, b.violation.ruleSource),
    )
    .map(({ violation }) => violation);
}

function byCallWeight(a: FileDependencyEdge, b: FileDependencyEdge): number {
  return (
    b.callWeight - a.callWeight ||
    compareCodePoints(a.sourceRelPath, b.sourceRelPath) ||
    compareCodePoints(a.targetRelPath, b.targetRelPath)
  );
}

/**
 * The set is compiled on its own because a whole policy's verdict names one rule
 * set only, and an allowed edge's verdict names none.
 */
function trackRuleSetUsage(ruleSet: BoundaryRuleSet): BoundaryRuleSetUsage {
  const { judge } = compileBoundaryPolicy({ ruleSets: [ruleSet] });
  // `layerOf` answers for the set without `root`; `judge` above keeps to the root.
  const { layerOf } = compileBoundaryPolicy({
    ruleSets: [{ source: ruleSet.source, layers: ruleSet.layers, exceptions: ruleSet.exceptions }],
  });
  const neededExceptions = new Set<BoundaryException>();
  const dependedOn = new Map<string, Set<string>>();
  const typeOnlyDependedOn = new Map<string, Set<string>>();

  return {
    recordEdge: (edge) => {
      const verdict = judge(edge);
      if (verdict.kind === "unassigned") return;
      if (verdict.kind === "excepted") neededExceptions.add(verdict.exception);
      const sourceLayer = layerOf(edge.source);
      const targetLayer = layerOf(edge.target);
      if (sourceLayer === undefined || targetLayer === undefined || sourceLayer === targetLayer) return;
      addToSet(dependedOn, sourceLayer, targetLayer);
      if (edge.typeOnly) addToSet(typeOnlyDependedOn, sourceLayer, targetLayer);
    },
    staleExceptions: () =>
      ruleSet.exceptions
        .filter((exception) => !neededExceptions.has(exception))
        .map((exception) => ({ ...exception, ruleSource: ruleSet.source })),
    unusedPermissions: () =>
      ruleSet.layers.flatMap(({ name, mayDependOn }) =>
        mayDependOn
          .filter(({ layer, typeOnly }) => !(typeOnly ? typeOnlyDependedOn : dependedOn).get(name)?.has(layer))
          .map(({ layer }) => ({ ruleSource: ruleSet.source, layer: name, permission: layer })),
      ),
  };
}

function findPermissionCycles({ source, layers }: BoundaryRuleSet): DeclaredBoundariesSummary["permissionCycles"] {
  const permitted = new Map(layers.map(({ name, mayDependOn }) => [name, mayDependOn.map(({ layer }) => layer)]));
  return tarjanScc(permitted)
    .map((cycle) => [...cycle].sort(compareCodePoints))
    .sort(([a], [b]) => compareCodePoints(a, b))
    .map((cycle) => ({ ruleSource: source, layers: cycle }));
}

function summarizeUnassignedFiles(
  graph: FileDependencyGraph,
  isUnassigned: (relPath: RelPath) => boolean,
): DeclaredBoundariesSummary["unassigned"] {
  const relPaths = new Set<RelPath>(graph.files.map(({ relPath }) => relPath));
  for (const { sourceRelPath, targetRelPath } of graph.edges) relPaths.add(sourceRelPath).add(targetRelPath);

  const fileCountByDirectory = new Map<string, number>();
  let fileCount = 0;
  for (const relPath of relPaths) {
    if (!isUnassigned(relPath)) continue;
    fileCount++;
    increment(fileCountByDirectory, relPath.slice(0, Math.max(relPath.lastIndexOf("/"), 0)));
  }
  return {
    fileCount,
    directoryCount: fileCountByDirectory.size,
    topDirectories: [...fileCountByDirectory]
      .map(([directory, count]) => ({ directory, fileCount: count }))
      .sort((a, b) => b.fileCount - a.fileCount || compareCodePoints(a.directory, b.directory))
      .slice(0, UNASSIGNED_DIRECTORY_LIMIT),
  };
}

function increment(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function addToSet(sets: Map<string, Set<string>>, key: string, value: string): void {
  const values = sets.get(key);
  if (values) values.add(value);
  else sets.set(key, new Set([value]));
}
