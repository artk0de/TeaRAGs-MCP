/**
 * A tree edge as it was before the change, for the declaredBoundaries diff
 * family (bd tea-rags-mcp-r8hme.55.11). It is answered in the paths of that
 * time, because a layer owns a file by its path: an edge that moved with its
 * file is the same edge, and the family sees which layer the file left.
 */

import type { BoundaryEdge } from "../../../../contracts/types/boundary-policy.js";
import type { ReviewFileEdge } from "../../../../contracts/types/codegraph-storage.js";
import type { FileDependencyEdge } from "../../../../contracts/types/codegraph.js";
import { hasImportEvidence, type ReviewEdgeOverlay } from "../../../../domains/trajectory/codegraph/symbols/index.js";
import type { DiffDetectorBoundaryReading } from "../diff-detector-run.js";

interface EdgesBeforeChange {
  /** `ReviewChangeEdges.readEdgesAtBase`'s answer: sources and targets at their base paths. */
  edgesAtBase?: ReviewEdgeOverlay;
  indexedEdges: readonly FileDependencyEdge[];
  /** New path → old path of every file the change moved, whichever collection owns it. */
  renamedFrom?: ReadonlyMap<string, string>;
}

/**
 * The merge-base alone decides for a source whose base text was read; the index
 * answers for any other.
 */
export function boundaryEdgeBeforeChange({
  edgesAtBase,
  indexedEdges,
  renamedFrom,
}: EdgesBeforeChange): DiffDetectorBoundaryReading["edgeBeforeChange"] {
  const oldPathOf = (relPath: string): string => renamedFrom?.get(relPath) ?? relPath;
  return (edge) => {
    const source = oldPathOf(edge.source);
    const target = oldPathOf(edge.target);
    const isSamePair = (candidate: ReviewFileEdge | FileDependencyEdge): boolean =>
      candidate.sourceRelPath === source && candidate.targetRelPath === target;
    if (edgesAtBase?.masked.has(source)) {
      const atBase = edgesAtBase.edgesFrom(source).find(isSamePair);
      return atBase === undefined || atBase.withoutImportText ? undefined : toBoundaryEdge(atBase);
    }
    const indexed = indexedEdges.find(isSamePair);
    return indexed !== undefined && hasImportEvidence(indexed) ? toBoundaryEdge(indexed) : undefined;
  };
}

/** Both reads know an edge's kind, so an absent flag means a runtime reference, not "unknown". */
function toBoundaryEdge({ sourceRelPath, targetRelPath, typeOnly }: ReviewFileEdge | FileDependencyEdge): BoundaryEdge {
  return { source: sourceRelPath, target: targetRelPath, typeOnly: typeOnly === true };
}
