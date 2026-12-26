/**
 * A tree edge as it was before the change, for the declaredBoundaries diff
 * family (bd tea-rags-mcp-r8hme.55.11). It is answered in the paths of that
 * time, because a layer owns a file by its path: an edge that moved with its
 * file is the same edge, and the family sees which layer the file left.
 */

import type { BoundaryEdge } from "../../../../contracts/types/boundary-policy.js";
import type { ReviewFileEdge } from "../../../../contracts/types/codegraph-storage.js";
import type { FileDependencyEdge } from "../../../../contracts/types/codegraph.js";
import { hasImportEvidence } from "../../../../domains/trajectory/codegraph/symbols/index.js";
import type { DiffDetectorBoundaryReading } from "../diff-detector-run.js";
import type { ReviewChangeEdges } from "./review-section-provider.js";

interface EdgesBeforeChange extends Pick<ReviewChangeEdges, "baseOverlay" | "baseEdgesIntoRenamedFiles"> {
  indexedEdges: readonly FileDependencyEdge[];
  /** New path → old path of the files the change moved. */
  renamedFrom?: ReadonlyMap<string, string>;
}

/**
 * The merge-base decides whenever its text of the source was read. The index
 * answers for a source it was not read for, and for a moved target: base text
 * names the target's old path, which a resolver probing the tree may miss.
 */
export function boundaryEdgeBeforeChange({
  baseOverlay,
  baseEdgesIntoRenamedFiles = [],
  indexedEdges,
  renamedFrom,
}: EdgesBeforeChange): DiffDetectorBoundaryReading["edgeBeforeChange"] {
  const oldPathOf = (relPath: string): string => renamedFrom?.get(relPath) ?? relPath;
  return (edge) => {
    const source = oldPathOf(edge.source);
    const target = oldPathOf(edge.target);
    const isSamePair = (candidate: ReviewFileEdge | FileDependencyEdge): boolean =>
      candidate.sourceRelPath === source && candidate.targetRelPath === target;
    const atBase = baseOverlay?.edgesFrom(source).find(isSamePair) ?? baseEdgesIntoRenamedFiles.find(isSamePair);
    if (atBase !== undefined) return atBase.withoutImportText ? undefined : toBoundaryEdge(atBase);
    if (baseOverlay?.masked.has(source) && target === edge.target) return undefined;
    const indexed = indexedEdges.find(isSamePair);
    return indexed !== undefined && hasImportEvidence(indexed) ? toBoundaryEdge(indexed) : undefined;
  };
}

/** Both reads know an edge's kind, so an absent flag means a runtime reference, not "unknown". */
function toBoundaryEdge({ sourceRelPath, targetRelPath, typeOnly }: ReviewFileEdge | FileDependencyEdge): BoundaryEdge {
  return { source: sourceRelPath, target: targetRelPath, typeOnly: typeOnly === true };
}
