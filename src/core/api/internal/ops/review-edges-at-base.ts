/**
 * The scope files' edges as the merge-base held them, for the
 * `declaredBoundaries` diff family (bd tea-rags-mcp-r8hme.55.11). Base text
 * resolves here against the file set and the definitions OF THE BASE: a file
 * the change moved answers at its old path, whichever way its import spells it.
 *
 * The other base read (`readDiffBaseEdges`) resolves base text against the
 * TREE — it answers "which tree edge was there before", in tree paths. This one
 * answers in base paths, because a layer owns a file by its path.
 */

import { createCatFileBatch, gitPathFromRoot } from "../../../adapters/vcs/index.js";
import type { FileExtraction } from "../../../contracts/types/codegraph.js";
import { ReviewEdgeOverlay } from "../../../domains/trajectory/codegraph/symbols/index.js";
import type { DiffScopeRead } from "./diff-scope-reader.js";
import {
  extractReviewFile,
  extractWorkingTreeFile,
  isWalkedReviewFile,
  resolveReviewFileEdges,
  type ReviewEdgeExtractionDeps,
  type ReviewEdgeReadContext,
  type ReviewSymbolTableRead,
} from "./review-edge-overlay.js";
import { buildBaseSymbolTable, isCodegraphPath, type IndexedSymbolRowsRead } from "./review-symbol-table.js";

/** What the review already holds of the merge-base when this read is asked for. */
export interface MergeBaseSources {
  /** The git repository's root and the reviewed tree's path under it. */
  toplevel: string;
  prefix: string;
  /** The scope files' base texts, walked, by the path the base held them at. */
  walkedByBasePath: ReadonlyMap<string, FileExtraction>;
}

/**
 * One review's read. A source whose read was skipped is not in the overlay:
 * its indexed edges stand for it.
 */
export async function readEdgesAtMergeBase(
  scope: Pick<DiffScopeRead, "workTree" | "mergeBase" | "touchedFiles" | "renamedFrom" | "wholeChangeRenamedFrom">,
  deps: ReviewEdgeExtractionDeps,
  mergeBaseSources: MergeBaseSources,
  tree: { context: ReviewEdgeReadContext; fileExists: (relPath: string) => boolean },
  indexedSymbols: IndexedSymbolRowsRead,
): Promise<ReviewEdgeOverlay> {
  const renamedFrom = scope.wholeChangeRenamedFrom ?? scope.renamedFrom ?? new Map<string, string>();
  const changedPaths = new Set([...scope.touchedFiles, ...renamedFrom.keys(), ...renamedFrom.values()]);
  const oldPaths = new Set(renamedFrom.values());
  // A file the change creates stays in the set: an import that named it before
  // it existed is judged by path, so its breach is as old as the import.
  const fileExistsAtBase = (relPath: string): boolean => {
    if (oldPaths.has(relPath)) return true;
    if (renamedFrom.has(relPath)) return false;
    return changedPaths.has(relPath) || tree.fileExists(relPath);
  };
  const readSymbolTable = async (): Promise<ReviewSymbolTableRead> => {
    if ("unavailable" in indexedSymbols) return indexedSymbols;
    const extractions = await walkChangedFilesAtBase(
      scope,
      deps,
      mergeBaseSources,
      tree.context,
      [...changedPaths].filter((relPath) => isCodegraphPath(relPath) && fileExistsAtBase(relPath)),
    );
    return { table: buildBaseSymbolTable(indexedSymbols.rows, { changedPaths, fileExistsAtBase, extractions }) };
  };
  const context: ReviewEdgeReadContext = {
    ...tree.context,
    symbolTable: await readSymbolTable(),
    projectFileExists: fileExistsAtBase,
  };
  const reads = [...mergeBaseSources.walkedByBasePath.values()].map((walked) =>
    resolveReviewFileEdges(deps, scope.workTree, walked, context),
  );
  return new ReviewEdgeOverlay(reads.filter((read) => read.skip === undefined));
}

/** The changed files' base texts, walked; a file the base did not hold is walked as the tree holds it. */
async function walkChangedFilesAtBase(
  scope: Pick<DiffScopeRead, "workTree" | "mergeBase">,
  deps: ReviewEdgeExtractionDeps,
  { toplevel, prefix, walkedByBasePath }: MergeBaseSources,
  context: ReviewEdgeReadContext,
  relPaths: readonly string[],
): Promise<FileExtraction[]> {
  const extractions: FileExtraction[] = [];
  const blobs = createCatFileBatch(toplevel);
  try {
    for (const relPath of relPaths) {
      const text = await blobs.read(scope.mergeBase, gitPathFromRoot(relPath, prefix));
      const walked =
        text === ""
          ? extractWorkingTreeFile(deps, scope.workTree, relPath, context)
          : (walkedByBasePath.get(relPath) ?? extractReviewFile(deps, relPath, text, context));
      if (isWalkedReviewFile(walked)) extractions.push(walked);
    }
  } finally {
    await blobs.close();
  }
  return extractions;
}
