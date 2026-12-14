import type { DiffDetectorFinding } from "../../../../contracts/types/diff-detector-finding.js";
import type { DiffDetectorCatalog, DiffDetectorGraphReader, DiffFamilyDetector } from "./diff-family-detector.js";
import { componentPairViolatedAtBase, wasEfferentBeforeChange } from "./pre-existing.js";
import { detectorStatus, format3, round3, withRenderedSubject } from "./shared.js";

type DiffDetectorComponentFact = NonNullable<ReturnType<DiffDetectorCatalog["componentOf"]>>;

/**
 * Stable Dependencies over what the diff GENUINELY adds: an edge A -> B
 * whose target end is markedly less stable than its source end. The edge
 * set is the subtraction's output (bd tea-rags-mcp-89k7k.14) — a pair the
 * indexed graph already holds is the diff NOT adding it. Both ends must map
 * to report components — the band predicate is the report's own, injected;
 * an end without component facts is a silent skip, not a clean verdict.
 *
 * POST-DIFF FANS (bd tea-rags-mcp-umliz): the whole-repo detector judges a
 * component pair on the graph that HOLDS the edge, while the catalog's facts
 * are the index's, which does not. A target nothing depended on reads
 * I = Ce/(0 + Ce) = 1.0 there by construction, so its first consumer was
 * flagged whatever the target's real volatility. So each end is judged at
 * its fans after the diff: the target's Ca gains every distinct source file
 * of the diff's added edges into it that the index does not already count as
 * afferent to it, the source's Ce every such file the index does not count as
 * efferent — the report's own I = Ce/(Ca + Ce) over those counts (`instabilityAfterDiff`).
 * A catalog that serves no fan counts keeps its instability: a missing fact is
 * never read as "no edges".
 *
 * `preExisting` (bd tea-rags-mcp-89k7k.1.19.2, spec D9): the diff BASE already
 * held another edge of the same component pair — read from the base edges
 * of the source component's changed files, and from the indexed graph for its
 * unchanged files (the index equals the base there).
 */
export const stableDependenciesDetector: DiffFamilyDetector = {
  family: "stableDependencies",
  judge: ({ scope, addedDependencyEdges, catalog, baseEdges, graph }) => {
    const componentNameOf = (relPath: string): string | undefined => catalog.componentOf(relPath)?.name;
    const changedFilesOf = (component: string): readonly string[] =>
      scope.changedFiles.filter((relPath) => componentNameOf(relPath) === component);
    const changed = new Set(scope.changedFiles);
    const unchanged = {
      filesOf: (component: string): readonly string[] =>
        catalog.filesOf(component).filter((file) => !changed.has(file)),
      graph,
    };
    const { newlyAfferentFiles, newlyEfferentFiles } = newlyCountedFanFiles(addedDependencyEdges, catalog, graph);
    const instabilityOf = (component: DiffDetectorComponentFact): number =>
      instabilityAfterDiff(
        component,
        newlyAfferentFiles.get(component.name)?.size ?? 0,
        newlyEfferentFiles.get(component.name)?.size ?? 0,
      );
    const findings: DiffDetectorFinding[] = [];
    for (const edge of addedDependencyEdges) {
      const sourceComponent = catalog.componentOf(edge.source);
      const targetComponent = catalog.componentOf(edge.target);
      if (sourceComponent === undefined || targetComponent === undefined) continue;
      if (sourceComponent.name === targetComponent.name) continue;
      const sourceInstability = instabilityOf(sourceComponent);
      const targetInstability = instabilityOf(targetComponent);
      if (!catalog.isMarkedlyLessStable(targetInstability, sourceInstability)) continue;
      const preExisting = componentPairViolatedAtBase(
        { sourceComponent: sourceComponent.name, targetComponent: targetComponent.name },
        baseEdges,
        componentNameOf,
        changedFilesOf,
        unchanged,
      );
      findings.push(
        withRenderedSubject({
          detector: "stableDependencies",
          endpoints: {
            kind: "componentEdge",
            sourceComponent: sourceComponent.name,
            targetComponent: targetComponent.name,
            sourceRelPath: edge.source,
            targetRelPath: edge.target,
          },
          evidence: {
            sourceInstability: round3(sourceInstability),
            targetInstability: round3(targetInstability),
          },
          detail:
            `the diff leans on the markedly-less-stable side: ${edge.target}'s component ${targetComponent.name} ` +
            `(I=${format3(targetInstability)}) is markedly less stable than ${edge.source}'s ` +
            `${sourceComponent.name} (I=${format3(sourceInstability)})`,
          // The root assembling unstable concretes is the root's job; the root
          // is the measured entry-facade component: annotated, still reported.
          ...(sourceComponent.entryFacade ? { compositionRoot: true as const } : {}),
          // Measured composition evidence (bd tea-rags-mcp-r8hme.52.17): the
          // report's own flags, annotated, still reported.
          ...(catalog.isCompositionTable?.(edge.source) ? { compositionTable: true as const } : {}),
          ...(sourceComponent.parentSurface ? { parentSurface: true as const } : {}),
          ...(preExisting ? { preExisting: true as const } : {}),
        }),
      );
    }
    return { findings, status: detectorStatus("stableDependencies", findings.length) };
  },
};

/**
 * The distinct files the diff's added cross-component edges newly count, per
 * component: afferent into the target component, efferent out of the source
 * component. "Newly" is against the INDEXED graph, because the catalog's Ca/Ce
 * are the index's — a file the index already counts moves neither fan again.
 * An absent graph port counts the file (an empty graph, never "already held").
 */
function newlyCountedFanFiles(
  addedDependencyEdges: readonly { source: string; target: string }[],
  catalog: DiffDetectorCatalog,
  graph: DiffDetectorGraphReader | undefined,
): {
  newlyAfferentFiles: ReadonlyMap<string, ReadonlySet<string>>;
  newlyEfferentFiles: ReadonlyMap<string, ReadonlySet<string>>;
} {
  const componentNameOf = (relPath: string): string | undefined => catalog.componentOf(relPath)?.name;
  const indexedTargets = (relPath: string): ReadonlySet<string> =>
    new Set(graph?.edgesFrom(relPath).map((indexed) => indexed.target) ?? []);
  const newlyAfferentFiles = new Map<string, Set<string>>();
  const newlyEfferentFiles = new Map<string, Set<string>>();
  for (const edge of addedDependencyEdges) {
    const sourceComponent = componentNameOf(edge.source);
    const targetComponent = componentNameOf(edge.target);
    if (sourceComponent === undefined || targetComponent === undefined || sourceComponent === targetComponent) {
      continue;
    }
    const targets = indexedTargets(edge.source);
    if (![...targets].some((target) => componentNameOf(target) === targetComponent)) {
      addTo(newlyAfferentFiles, targetComponent, edge.source);
    }
    if (!wasEfferentBeforeChange(edge.source, sourceComponent, () => targets, componentNameOf)) {
      addTo(newlyEfferentFiles, sourceComponent, edge.source);
    }
  }
  return { newlyAfferentFiles, newlyEfferentFiles };
}

/** I = Ce/(Ca + Ce) over the post-diff fans; the catalog's instability when it serves no fan counts. */
function instabilityAfterDiff(
  component: DiffDetectorComponentFact,
  newlyAfferentFileCount: number,
  newlyEfferentFileCount: number,
): number {
  const { afferentCount, efferentCount } = component;
  if (afferentCount === undefined || efferentCount === undefined) return component.instability;
  const afferentAfter = afferentCount + newlyAfferentFileCount;
  const efferentAfter = efferentCount + newlyEfferentFileCount;
  const fanAfter = afferentAfter + efferentAfter;
  return fanAfter === 0 ? 0 : efferentAfter / fanAfter;
}

function addTo(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key);
  if (set === undefined) map.set(key, new Set([value]));
  else set.add(value);
}
