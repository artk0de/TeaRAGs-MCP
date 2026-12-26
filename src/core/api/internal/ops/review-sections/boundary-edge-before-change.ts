/**
 * What a tree edge was before the change, for the declaredBoundaries diff
 * family (bd tea-rags-mcp-r8hme.55.11). It is answered in the paths of that
 * time, because a layer owns a file by its path: an edge that moved with its
 * file is the same edge, and the family sees which layer the file left.
 */

import type { BoundaryEdge } from "../../../../contracts/types/boundary-policy.js";
import type { ReviewFileEdge } from "../../../../contracts/types/codegraph-storage.js";
import type { FileDependencyEdge } from "../../../../contracts/types/codegraph.js";
import { hasImportEvidence, type ReviewEdgeOverlay } from "../../../../domains/trajectory/codegraph/symbols/index.js";
import type { DiffDetectorBoundaryReading } from "../diff-detector-run.js";
import type { ReviewEdgesAtBase } from "../review-edges-at-base.js";

/** `ReviewChangeEdges.readEdgesAtBase`'s answer, when there is one, over the index. */
interface EdgesBeforeChange extends Partial<ReviewEdgesAtBase> {
  indexedEdges: readonly FileDependencyEdge[];
  /** New path → old path of every file the change moved, whichever collection owns it. */
  renamedFrom?: ReadonlyMap<string, string>;
}

/**
 * The merge-base alone decides for a source whose base text was read; the index
 * answers for any other. A pair the base did not hold is still old when an
 * import that was there reaches the target now: that import's own edge answers.
 */
export function boundaryEdgesBeforeChange({
  edgesAtBase,
  importsAtBase,
  indexedEdges,
  renamedFrom,
}: EdgesBeforeChange): DiffDetectorBoundaryReading["edgesBeforeChange"] {
  const oldPathOf = (relPath: string): string => renamedFrom?.get(relPath) ?? relPath;
  return (edge) => {
    const source = oldPathOf(edge.source);
    const target = oldPathOf(edge.target);
    const isSamePair = (candidate: ReviewFileEdge | FileDependencyEdge): boolean =>
      candidate.sourceRelPath === source && candidate.targetRelPath === target;
    if (edgesAtBase?.masked.has(source)) {
      const samePair = edgesAtBase.edgesFrom(source).find(isSamePair);
      if (samePair !== undefined && !samePair.withoutImportText) return [toBoundaryEdge(samePair)];
      const imports = importsAtBase?.get(source) ?? [];
      return imports.filter(({ treeTargets }) => treeTargets.has(edge.target)).map((read) => toBoundaryEdge(read.edge));
    }
    const indexed = indexedEdges.find(isSamePair);
    return indexed !== undefined && hasImportEvidence(indexed) ? [toBoundaryEdge(indexed)] : [];
  };
}

/**
 * The old edges a new one may be the rewrite of: the change moved the file they
 * reached, put the new edge's target in front of it, and the importer reaches
 * the moved file no other way. Content ties the two, so an import that merely
 * went from one file of a layer to another is not among them.
 */
export function boundaryEdgesRewrittenAs({
  edgesAtBase,
  importsAtBase,
  movedFilesBehind,
  renamedFrom,
  overlay,
}: Pick<EdgesBeforeChange, "renamedFrom"> &
  Partial<ReviewEdgesAtBase> & {
    /** The reviewed tree's edges. */
    overlay: ReviewEdgeOverlay;
  }): DiffDetectorBoundaryReading["edgesRewrittenAs"] {
  return (edge) => {
    const movedFiles = movedFilesBehind?.get(edge.target);
    if (edgesAtBase === undefined || movedFiles === undefined) return [];
    const source = renamedFrom?.get(edge.source) ?? edge.source;
    const treeTargets = overlay.edgesFrom(edge.source).map(({ targetRelPath }) => targetRelPath);
    const isStillImported = (oldTarget: string): boolean =>
      treeTargets.some((target) => renamedFrom?.get(target) === oldTarget) ||
      (importsAtBase?.get(source) ?? []).some(
        (read) => read.edge.targetRelPath === oldTarget && treeTargets.some((target) => read.treeTargets.has(target)),
      );
    return edgesAtBase
      .edgesFrom(source)
      .filter((old) => !old.withoutImportText && movedFiles.has(old.targetRelPath))
      .filter((old) => !isStillImported(old.targetRelPath))
      .map(toBoundaryEdge);
  };
}

/** Both reads know an edge's kind, so an absent flag means a runtime reference, not "unknown". */
function toBoundaryEdge({ sourceRelPath, targetRelPath, typeOnly }: ReviewFileEdge | FileDependencyEdge): BoundaryEdge {
  return { source: sourceRelPath, target: targetRelPath, typeOnly: typeOnly === true };
}
