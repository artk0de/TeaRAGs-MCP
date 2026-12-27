/**
 * The whole-repo report's derived FACTS (bd tea-rags-mcp-89k7k.1.4, F3 slice
 * 2): the production graph read, the component partition over the
 * leaking-abstraction facade classification, the main-sequence distance map,
 * and the instability band predicate — extracted out of
 * `architecture-report-ops.ts` so the diff-scoped detector run (F2's
 * `DiffDetectorRun`) consumes the SAME derivations the report judges through
 * instead of a copy. OWNED by the report (a fact changes only when the
 * report's judgement changes), CONSUMED by both the report and the
 * diff-scoped review; nothing here judges a diff — that is
 * `diff-detector-run.ts`'s layer.
 *
 * Move, not rewrite: the report re-points its call sites here and its
 * untouched suite is the regression gate. The one piece the report never
 * needed — the per-component main-sequence DISTANCE map and the catalog over
 * it — exists for the diff run alone and says so where it does.
 */

import type { BoundaryPolicy } from "../../../contracts/types/boundary-policy.js";
import type {
  FileDependencyGraph,
  FileDependencyGraphFile,
  GraphDbClient,
  RelPath,
} from "../../../contracts/types/codegraph.js";
import type { DeclaredDependencyScopes } from "../../../contracts/types/language.js";
import {
  buildComponentGraph,
  buildLayeringModel,
  classifyTestSupportFiles,
  compileLayerOwnership,
  createFacadeLeakEdgeJudge,
  DEFAULT_SDP_TOLERANCE,
  detectLeakingAbstractions,
  detectMainSequenceDeviations,
  excludeNonProductionFiles,
  measureLayeringFoundationComponents,
  measureLayeringFoundationTerminalComponents,
  resolveExternalImports,
  resolveUnwalkedImportEdges,
  type ComponentGraph,
  type FacadeLeakEdgeJudge,
  type FacadeLeakEdgeVerdict,
  type IndexedFileImports,
  type LayeringModel,
  type LeakingAbstractionReport,
  type ProductionDependencyGraph,
  type TreeFileTextLookup,
} from "../../../domains/trajectory/codegraph/symbols/index.js";
import { buildNonProductionPathFilter, type PathFilter } from "../../../primitives/paths/index.js";
import type { DiffDetectorCatalog } from "./diff-detector-run.js";

/**
 * Every indexed file's declared module specifiers (`payload.imports`) and
 * whether it is a test, keyed by repo-relative path. The codegraph walks no
 * test, generated or policy-excluded file, so this is the only record of what
 * those import (bd tea-rags-mcp-89k7k.35.3).
 */
export type IndexedFileImportLookup = () => Promise<ReadonlyMap<RelPath, IndexedFileImports>>;

/**
 * What the addressed tree's manifests declare, from ONE manifest read: the
 * development-only packages (bd tea-rags-mcp-89k7k.35.3) and the runtime ones
 * (bd tea-rags-mcp-r8hme.55.1). A test-support classification input, read from
 * the working tree by the composition root. A bare set is the development-only
 * half with no runtime declaration known.
 */
export type DeclaredTestDependencyLookup = () => DeclaredDependencyScopes | ReadonlySet<string>;

export type { TreeFileTextLookup };

/** What the test-support exclusion took out of the production graph. */
export interface TestSupportExclusionCounts {
  /** Walked files only tests and other test support import. */
  excludedFileCount: number;
  /** Edges with a test-support endpoint, left after the non-production exclusion. */
  excludedEdgeCount: number;
  /**
   * Distinct dependencies (packages, unwalked files) tests import and no
   * production file does — the positive evidence test support is tied to.
   */
  testOnlyDependencyCount: number;
  /**
   * Walked files nothing imports that import a dependency the manifests
   * declare for development only (bd tea-rags-mcp-r8hme.52.14) — stories,
   * bundler configs. Counted in `excludedFileCount`, with what only they reach.
   */
  developmentRootCount: number;
}

/**
 * The production graph plus the filter that shaped it — the report re-uses the
 * filter for the member-edge privacy pass, so it names test support too.
 */
export interface ProductionArchitectureGraph extends ProductionDependencyGraph {
  nonProduction: PathFilter;
  testSupport: TestSupportExclusionCounts;
  /**
   * This read with the test support `isKept` answers true for left in. Computed
   * per call from the graph AS READ: an edge overlay or a restructure laid over
   * `graph` afterwards is not in it.
   */
  keepTestSupport: (
    isKept: (relPath: RelPath) => boolean,
  ) => Pick<ProductionArchitectureGraph, "graph" | "nonProduction">;
}

/**
 * Reads the indexed file dependency graph ONCE and applies the report's
 * non-production exclusion (bd tea-rags-mcp-r8hme.9) and then its test-support
 * exclusion (bd tea-rags-mcp-89k7k.35.3): every detector the report runs, and
 * every detector the diff-scoped run wires, judges THIS graph.
 *
 * Test support is derived from the import relation, not from names: a walked
 * file every importer of which is a test or test support AND which imports a
 * test-only dependency or other test support (`classifyTestSupportFiles`).
 * Importers are the graph's edges plus the resolved payload imports of the
 * files the codegraph does not walk (`resolveUnwalkedImportEdges`) — a test is
 * the only kind that makes support, a generated importer keeps its target
 * production; the dependencies are every indexed file's payload imports of
 * packages and unwalked files (`resolveExternalImports`). It is classified over the
 * graph BEFORE the non-production cut, so a script importing a file still
 * counts as a non-test importer. Without `readIndexedFileImports` no test
 * importer is known and nothing is classified. `readTreeFileText` lets the
 * development roots name a separate build's tree by a path literal (bd
 * tea-rags-mcp-r8hme.52.19). `readDeclaredTestDependencies` also tells which
 * packages ship at run time: those never make test support, so a process entry
 * point only tests import stays (bd tea-rags-mcp-r8hme.55.1).
 */
export async function readProductionArchitectureGraph(
  graphDb: Pick<GraphDbClient, "readFileDependencyGraph">,
  readIndexedFileImports?: IndexedFileImportLookup,
  readDeclaredTestDependencies?: DeclaredTestDependencyLookup,
  readTreeFileText?: TreeFileTextLookup,
): Promise<ProductionArchitectureGraph> {
  // Both whole-index reads start together, and the synchronous manifest read
  // runs while they are in flight (bd tea-rags-mcp-pqdw4); the no-op catch
  // keeps a rejection unhandled-free if the manifest read throws first — the
  // await below still sees it.
  const reads = Promise.all([graphDb.readFileDependencyGraph(), readIndexedFileImports?.()]);
  reads.catch(() => undefined);
  const declaredDependencies = readIndexedFileImports ? readDeclaredTestDependencies?.() : undefined;
  const [indexed, importsByFile] = await reads;
  const nonProductionPaths = buildNonProductionPathFilter();
  const withoutTooling = excludeNonProductionFiles(indexed, nonProductionPaths);
  const { testSupport, testOnlyDependencyCount, developmentRootCount } = classifyIndexedTestSupport(
    indexed,
    importsByFile,
    declaredDependencies,
    readTreeFileText,
  );
  const excludeTestSupport = (isExcluded: (relPath: RelPath) => boolean) => ({
    ...excludeNonProductionFiles(withoutTooling.graph, { ignores: isExcluded }),
    nonProduction: { ignores: (relPath: RelPath) => nonProductionPaths.ignores(relPath) || isExcluded(relPath) },
  });
  const production = excludeTestSupport((relPath) => testSupport.has(relPath));
  return {
    graph: production.graph,
    excludedFileCount: withoutTooling.excludedFileCount,
    excludedEdgeCount: withoutTooling.excludedEdgeCount,
    testSupport: {
      excludedFileCount: production.excludedFileCount,
      excludedEdgeCount: production.excludedEdgeCount,
      testOnlyDependencyCount,
      developmentRootCount,
    },
    nonProduction: production.nonProduction,
    keepTestSupport: (isKept) => {
      const { graph, nonProduction } = excludeTestSupport((relPath) => testSupport.has(relPath) && !isKept(relPath));
      return { graph, nonProduction };
    },
  };
}

/**
 * The graph a declared policy is judged over (bd tea-rags-mcp-r8hme.55.15): the
 * production graph, and the inferred test support a layer owns. A declaration
 * outranks the inference, which a wrong guess would otherwise turn into an
 * unjudged layer. A path that is non-production by its name stays out, and so
 * does test support no layer owns.
 */
export function declaredBoundaryGraphOf(
  production: ProductionArchitectureGraph,
  policy: BoundaryPolicy,
): Pick<ProductionArchitectureGraph, "graph" | "nonProduction"> {
  return production.keepTestSupport(compileLayerOwnership(policy));
}

/**
 * Test support over the whole indexed graph, and the size of the test-only
 * dependency set it rests on. Without the indexed imports no test importer is
 * known and nothing is classified.
 */
function classifyIndexedTestSupport(
  indexed: FileDependencyGraph,
  importsByFile: ReadonlyMap<RelPath, IndexedFileImports> | undefined,
  declaredDependencies: ReturnType<DeclaredTestDependencyLookup> | undefined,
  readTreeFileText: TreeFileTextLookup | undefined,
): { testSupport: ReadonlySet<RelPath>; testOnlyDependencyCount: number; developmentRootCount: number } {
  if (!importsByFile) return { testSupport: new Set(), testOnlyDependencyCount: 0, developmentRootCount: 0 };
  const walkedFiles = indexed.files.map((f) => f.relPath);
  const { developmentOnly, runtime } =
    declaredDependencies !== undefined && "runtime" in declaredDependencies
      ? declaredDependencies
      : { developmentOnly: declaredDependencies ?? [], runtime: [] };
  const { files, testOnlyDependencies, developmentRoots } = classifyTestSupportFiles(
    indexed,
    resolveUnwalkedImportEdges(importsByFile, walkedFiles),
    resolveExternalImports(importsByFile, walkedFiles),
    new Set(developmentOnly),
    importsByFile,
    readTreeFileText,
    new Set(runtime),
  );
  return {
    testSupport: files,
    testOnlyDependencyCount: testOnlyDependencies.size,
    developmentRootCount: developmentRoots.size,
  };
}

/** The component partition with the facade classification it was built from. */
export interface ArchitectureComponentFacts {
  /** The facade classification (`leaks.modules`) — which directories are measured modules, which file is each one's facade. */
  leaks: LeakingAbstractionReport;
  /** The component map (bd tea-rags-mcp-r8hme.7): every module A4 assessed, namespaces or plain directories elsewhere — the one partition every component detector judges (bd tea-rags-mcp-r8hme.52.7). */
  components: ComponentGraph;
  /**
   * The leaks report's facade-leak rule as an edge predicate (bd
   * tea-rags-mcp-hv38q) — what the diff run's leakingAbstraction asks of an
   * edge the graph may not hold, so both pipelines name the same leaks.
   */
  facadeLeakJudge: FacadeLeakEdgeJudge;
}

/**
 * The report's component partition over one graph: facade classification
 * first (adoption always counted over the whole graph handed in), components
 * built from its assessed modules. `sourcePathPattern` scopes only the leaks
 * REPORT's violations, never the partition — the same asymmetry
 * `detectLeakingAbstractions` documents. Moved verbatim from
 * `ArchitectureReportOps#build`; the report passes its request's
 * `pathPattern`, the diff run passes none. `componentRelabel` is a what-if
 * restructuring's component pins (bd tea-rags-mcp-r8hme.21).
 * `excludedFromGraph` is the filter the production graph was cut by
 * (`ProductionArchitectureGraph.nonProduction`): the facade-leak judge never
 * answers for an edge the report's graph could not hold (bd tea-rags-mcp-hv38q).
 */
export function deriveArchitectureComponentFacts(
  graph: FileDependencyGraph,
  sourcePathPattern?: string,
  componentRelabel?: ReadonlyMap<RelPath, string>,
  excludedFromGraph?: PathFilter,
): ArchitectureComponentFacts {
  const leaks = detectLeakingAbstractions(graph, { sourcePathPattern });
  return {
    leaks,
    components: buildComponentGraph(graph, leaks.modules, componentRelabel),
    facadeLeakJudge: createFacadeLeakEdgeJudge(graph, leaks, excludedFromGraph),
  };
}

/**
 * Per-component distance from the main sequence, for the components the
 * report's own detector REPORTS (`detectMainSequenceDeviations`, default
 * options — no volatility gate: that gate only decides pain-zone REPORTING,
 * never D). A component the report never reported off the sequence carries
 * no entry — the catalog reads that as D=0, ON the sequence, so a diff's
 * delta over it is the distance the diff itself creates. Diff-run-only
 * surface: the report judges the main sequence through its own scoped,
 * volatility-gated call and never reads this map.
 */
export function distanceFromMainSequenceByComponent(
  components: ComponentGraph,
  files: readonly FileDependencyGraphFile[],
): ReadonlyMap<string, number> {
  return measureMainSequenceDistances(components, files).distanceByComponent;
}

/**
 * {@link distanceFromMainSequenceByComponent} plus the detector's own
 * `summary.distanceThreshold` from the SAME call (bd
 * tea-rags-mcp-89k7k.1.19.2) — what the diff run's mainSequence `preExisting`
 * compares D before the diff against.
 */
export function measureMainSequenceDistances(
  components: ComponentGraph,
  files: readonly FileDependencyGraphFile[],
): { distanceByComponent: ReadonlyMap<string, number>; distanceThreshold: number } {
  const report = detectMainSequenceDeviations(components, files);
  return {
    distanceByComponent: new Map(report.violations.map((v) => [v.component, v.distance])),
    distanceThreshold: report.summary.distanceThreshold,
  };
}

/**
 * The files of the measured layering foundation (bd tea-rags-mcp-89k7k.35.11):
 * `measureLayeringFoundationComponents` over the SAME partition (`facts.components`
 * — the one partition every detector judges, bd tea-rags-mcp-r8hme.52.7) and
 * layering model the report's layering detector judges, mapped back to files —
 * the diff run addresses an edge's target by file. Diff-run-only surface: the
 * report reads the foundation off its layering summary. It carries the
 * foundation-terminal components too (bd tea-rags-mcp-r8hme.52.3,
 * `measureLayeringFoundationTerminalComponents`): exactly the set whose layer
 * skips the whole-repo layering exempts. `graph` is the graph `facts` was
 * derived from; `model` is the layering model over `facts.components` when the
 * caller already built it (the review's diff run reads the same model).
 */
export function measureLayeringFoundationFiles(
  graph: FileDependencyGraph,
  facts: ArchitectureComponentFacts,
  model: LayeringModel = buildLayeringModel(facts.components),
  foundationComponents: ReadonlySet<string> = measureLayeringFoundationAndTerminalComponents(graph, facts, model),
): ReadonlySet<RelPath> {
  const files = new Set<RelPath>();
  for (const [relPath, component] of facts.components.componentOf) {
    if (foundationComponents.has(component)) files.add(relPath);
  }
  return files;
}

/**
 * The measured layering foundation as COMPONENTS, terminals included — the
 * set the report's hub detector leaves out of Ce (bd tea-rags-mcp-g77p3,
 * `summary.foundation.components` + `terminalComponents`), and the set
 * {@link measureLayeringFoundationFiles} maps to files. One measurement, so the
 * diff run's hub reading and its foundation-terminal annotation name the same
 * foundation.
 */
export function measureLayeringFoundationAndTerminalComponents(
  graph: FileDependencyGraph,
  facts: ArchitectureComponentFacts,
  model: LayeringModel = buildLayeringModel(facts.components),
): ReadonlySet<string> {
  const { components } = facts;
  const foundations = measureLayeringFoundationComponents(components, graph.files, model);
  const terminals = measureLayeringFoundationTerminalComponents(components, model, foundations);
  return new Set([...foundations, ...terminals]);
}

/**
 * The report's own instability band as a predicate: `leanedOnInstability` is
 * markedly less stable than `leaningInstability` when it sits beyond
 * `DEFAULT_SDP_TOLERANCE` — the exact comparison the report's
 * Stable-Dependencies detector flags (`I(target) − I(source) > tolerance`).
 * The 1e-9 epsilon mirrors the detector's `INSTABILITY_DELTA_EPSILON`
 * ("beyond the tolerance by more than rounding"): a delta exactly AT the
 * tolerance is a few ULPs either side of it, and the report does not flag it.
 */
export function isMarkedlyLessStableBySdpBand(leanedOnInstability: number, leaningInstability: number): boolean {
  return leanedOnInstability - leaningInstability > DEFAULT_SDP_TOLERANCE + INSTABILITY_BAND_ROUNDING_EPSILON;
}

/** The detectors' rounding margin on the band; mirrors their private epsilon. */
const INSTABILITY_BAND_ROUNDING_EPSILON = 1e-9;

function groupFilesByComponent(componentOf: ReadonlyMap<RelPath, string>): ReadonlyMap<string, readonly RelPath[]> {
  const byComponent = new Map<string, RelPath[]>();
  for (const [relPath, component] of componentOf) {
    const files = byComponent.get(component);
    if (files === undefined) byComponent.set(component, [relPath]);
    else files.push(relPath);
  }
  return byComponent;
}

/**
 * `DiffDetectorCatalog` over the extracted facts: components, facades and the
 * band exactly as the whole-repo report derived them — consumed by
 * `DiffDetectorRun`, never recomputed there. `facadeOf` answers only for a
 * MEASURED module component (a directory component has no facade);
 * `facadeLeakOf` is the leaks report's own rule over one edge; an absent
 * main-sequence distance reads 0 (see
 * {@link distanceFromMainSequenceByComponent}). `componentOf` also serves the
 * component's `connectionCount` — the count the diff run's small-N guard
 * judges against the SDP floor (bd tea-rags-mcp-r8hme.45) — and its Ca/Ce
 * fan counts (bd tea-rags-mcp-89k7k.19): the inputs of the diff run's exact
 * I' = (Ce+k)/(Ca+Ce+k) recompute, read straight off the report's
 * `ArchitectureComponent` facts, never recomputed here.
 */
export class ArchitectureFactsCatalog implements DiffDetectorCatalog {
  private readonly componentOfRelPath: ReadonlyMap<RelPath, string>;
  private readonly componentsByName: ComponentGraph["components"];
  private readonly compositionTableFiles: ReadonlySet<RelPath>;
  private readonly facadeByComponent: ReadonlyMap<string, RelPath>;
  private readonly distances: ReadonlyMap<string, number>;
  private readonly layeringFoundationFiles: ReadonlySet<RelPath>;
  private readonly facadeLeakJudge: FacadeLeakEdgeJudge;
  /** Inverse of `componentOfRelPath`, built on first `filesOf` call. */
  private filesByComponent: ReadonlyMap<string, readonly RelPath[]> | undefined;

  constructor(
    facts: ArchitectureComponentFacts,
    distances: ReadonlyMap<string, number>,
    layeringFoundationFiles: ReadonlySet<RelPath>,
  ) {
    this.layeringFoundationFiles = layeringFoundationFiles;
    this.componentOfRelPath = facts.components.componentOf;
    this.componentsByName = facts.components.components;
    this.compositionTableFiles = facts.components.compositionTables?.files ?? new Set<RelPath>();
    this.facadeByComponent = new Map(
      [...facts.components.components]
        .map(([name, component]) => [name, component.facadeRelPath] as const)
        .filter((entry): entry is readonly [string, RelPath] => entry[1] !== null),
    );
    this.distances = distances;
    this.facadeLeakJudge = facts.facadeLeakJudge;
  }

  componentOf(relPath: string):
    | {
        name: string;
        instability: number;
        distanceFromMainSequence: number;
        connectionCount: number;
        afferentCount?: number;
        efferentCount?: number;
        entryFacade?: true;
        parentSurface?: true;
      }
    | undefined {
    const name = this.componentOfRelPath.get(relPath);
    if (name === undefined) return undefined;
    const component = this.componentsByName.get(name);
    if (component === undefined) return undefined;
    return {
      name,
      instability: component.instability,
      distanceFromMainSequence: this.distances.get(name) ?? 0,
      connectionCount: component.connectionCount,
      afferentCount: component.afferentCount,
      efferentCount: component.efferentCount,
      ...(component.entryFacade ? { entryFacade: true as const } : {}),
      ...(component.parentSurface ? { parentSurface: true as const } : {}),
    };
  }

  isCompositionTable(relPath: string): boolean {
    return this.compositionTableFiles.has(relPath);
  }

  filesOf(componentName: string): readonly string[] {
    this.filesByComponent ??= groupFilesByComponent(this.componentOfRelPath);
    return this.filesByComponent.get(componentName) ?? [];
  }

  facadeOf(componentName: string): string | undefined {
    return this.facadeByComponent.get(componentName);
  }

  facadeLeakOf(source: string, target: string): FacadeLeakEdgeVerdict | undefined {
    return this.facadeLeakJudge(source, target);
  }

  isMarkedlyLessStable(leanOn: number, leanedOn: number): boolean {
    return isMarkedlyLessStableBySdpBand(leanOn, leanedOn);
  }

  isLayeringFoundation(relPath: string): boolean {
    return this.layeringFoundationFiles.has(relPath);
  }
}
