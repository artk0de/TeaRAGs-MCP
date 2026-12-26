import type { BoundaryRuleSet } from "../../../../../contracts/types/boundary-policy.js";
import type { FileDependencyGraph } from "../../../../../contracts/types/codegraph.js";
import { compileBoundaryPolicy } from "../../../../../primitives/boundaries/index.js";
import { hasImportEvidence } from "./declared-boundaries.js";

/** How many file edges one permission of a rule set lets through. */
export interface BoundaryPermissionUse {
  layer: string;
  /** The layer that `layer` may depend on. */
  permission: string;
  /** For a type-only permission, the type-only edges alone: it does not cover the others. */
  edgeCount: number;
}

/**
 * One entry per permission, in declaration order. Counts the edges the detector
 * judges: those an import produced.
 */
export function countBoundaryPermissionUses(
  graph: FileDependencyGraph,
  { source, layers }: BoundaryRuleSet,
): BoundaryPermissionUse[] {
  const { layerOf } = compileBoundaryPolicy({ ruleSets: [{ source, layers, exceptions: [] }] });
  const edgeCounts = new Map<string, { all: number; typeOnly: number }>();
  for (const fileEdge of graph.edges) {
    if (!hasImportEvidence(fileEdge)) continue;
    const { sourceRelPath, targetRelPath, typeOnly } = fileEdge;
    const sourceLayer = layerOf(sourceRelPath);
    const targetLayer = layerOf(targetRelPath);
    if (sourceLayer === undefined || targetLayer === undefined) continue;
    const key = layerPairKey(sourceLayer, targetLayer);
    const counts = edgeCounts.get(key) ?? { all: 0, typeOnly: 0 };
    counts.all++;
    if (typeOnly) counts.typeOnly++;
    edgeCounts.set(key, counts);
  }
  return layers.flatMap(({ name, mayDependOn }) =>
    mayDependOn.map(({ layer: permission, typeOnly }) => ({
      layer: name,
      permission,
      edgeCount: edgeCounts.get(layerPairKey(name, permission))?.[typeOnly ? "typeOnly" : "all"] ?? 0,
    })),
  );
}

function layerPairKey(sourceLayer: string, targetLayer: string): string {
  return JSON.stringify([sourceLayer, targetLayer]);
}
