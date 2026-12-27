/**
 * The scope files' edges as the merge-base held them, for the
 * `declaredBoundaries` diff family (bd tea-rags-mcp-r8hme.55.11). Base text
 * resolves here against the file set and the definitions OF THE BASE: a file
 * the change moved answers at its old path, whichever way its import spells it.
 *
 * The other base read (`readDiffBaseEdges`) resolves base text against the
 * TREE — it answers "which tree edge was there before", in tree paths. This one
 * answers in base paths, because a layer owns a file by its path, and says per
 * import which tree file the same text reaches now.
 */

import { basename, dirname, join } from "node:path/posix";

import { createCatFileBatch, createCatFileBatchCheck, gitPathFromRoot } from "../../../adapters/vcs/index.js";
import type { ReviewFileEdge } from "../../../contracts/types/codegraph-storage.js";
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
import {
  buildBaseFileEdgeRunMaps,
  buildBaseSymbolTable,
  isCodegraphPath,
  type IndexedSymbolRowsRead,
} from "./review-symbol-table.js";

/** What the review already holds of the merge-base when this read is asked for. */
export interface MergeBaseSources {
  /** The git repository's root and the reviewed tree's path under it. */
  toplevel: string;
  prefix: string;
  /** The scope files' base texts, walked, by the path the base held them at. */
  walkedByBasePath: ReadonlyMap<string, FileExtraction>;
}

/** The scope files' edges as the merge-base held them, each in its base path. */
export interface ReviewEdgesAtBase {
  /** A source it does not mask could not be read there: its indexed edges stand for it. */
  edgesAtBase: ReviewEdgeOverlay;
  /** By source, the imports it already had, where the edge alone does not say what they reach now. */
  importsAtBase: ReadonlyMap<string, readonly BaseImportReading[]>;
  /**
   * By file the change created, the base paths of the moved files it imports or
   * re-exports: it is the barrel or package file put in front of them. Git's
   * rename map ties a file to its old path, so a deleted file is never here.
   */
  movedFilesBehind: ReadonlyMap<string, ReadonlySet<string>>;
}

/** One import of the base text, read on both sides of the change. */
export interface BaseImportReading {
  /** Its own edge before the change. */
  edge: ReviewFileEdge;
  /** The tree files the same text resolves to now. */
  treeTargets: ReadonlySet<string>;
}

type MergeBaseScope = Pick<
  DiffScopeRead,
  "workTree" | "mergeBase" | "touchedFiles" | "renamedFrom" | "wholeChangeRenamedFrom"
>;

/** One review's read. A source whose read was skipped is in neither part: its indexed edges stand for it. */
export async function readEdgesAtMergeBase(
  scope: MergeBaseScope,
  deps: ReviewEdgeExtractionDeps,
  mergeBaseSources: MergeBaseSources,
  tree: {
    context: ReviewEdgeReadContext;
    fileExists: (relPath: string) => boolean;
    isGraphFile: (relPath: string) => boolean;
  },
  indexedSymbols: IndexedSymbolRowsRead,
): Promise<ReviewEdgesAtBase> {
  const renamedFrom = scope.wholeChangeRenamedFrom ?? scope.renamedFrom ?? new Map<string, string>();
  const changedPaths = new Set([...scope.touchedFiles, ...renamedFrom.keys(), ...renamedFrom.values()]);
  const changedAtBase = await pathsHeldAt(scope.mergeBase, mergeBaseSources, changedPaths);
  const fileExistsAtBase = (relPath: string): boolean =>
    changedPaths.has(relPath) ? changedAtBase.has(relPath) : tree.fileExists(relPath);
  const walkedAtBase =
    "unavailable" in indexedSymbols
      ? []
      : await walkChangedFilesAtBase(
          scope,
          deps,
          mergeBaseSources,
          tree.context,
          [...changedAtBase].filter(isCodegraphPath),
        );
  // A resolver may cache its answers per table, so a table it has read never
  // changes: each file set gets a table of its own.
  const contextOver = (
    projectFileExists: (relPath: string) => boolean,
    extractions: readonly FileExtraction[],
  ): ReviewEdgeReadContext => {
    const symbolTable: ReviewSymbolTableRead =
      "unavailable" in indexedSymbols
        ? indexedSymbols
        : {
            table: buildBaseSymbolTable(indexedSymbols.rows, {
              changedPaths,
              projectFileExists,
              extractions,
              isGraphFile: tree.isGraphFile,
            }),
          };
    const fileEdgeRunMaps =
      "unavailable" in indexedSymbols
        ? undefined
        : buildBaseFileEdgeRunMaps(indexedSymbols.rows, {
            changedPaths,
            extractions,
            isGraphFile: tree.isGraphFile,
          });
    return { ...tree.context, symbolTable, fileEdgeRunMaps, projectFileExists };
  };
  const context = contextOver(fileExistsAtBase, walkedAtBase);
  const sources = [...mergeBaseSources.walkedByBasePath.values()]
    .map((walked) => ({ walked, read: resolveReviewFileEdges(deps, scope.workTree, walked, context) }))
    .filter(({ read }) => read.skip === undefined);

  const resolveImport = (extraction: FileExtraction, side: ReviewEdgeReadContext): readonly ReviewFileEdge[] =>
    new ReviewEdgeOverlay([resolveReviewFileEdges(deps, scope.workTree, extraction, side)]).edgesFrom(
      extraction.relPath,
    );
  const treePathByBasePath = new Map([...renamedFrom].map(([treePath, basePath]) => [basePath, treePath]));
  // An import that names a package reaches the files declaring what its file
  // uses of it, so one more name used is a new edge of the import that was there.
  const packageNamesUsedInTree = (walked: FileExtraction): FileExtraction["packageQualifiedNames"] => {
    const atBase = walked.packageQualifiedNames;
    if (atBase === undefined) return undefined;
    const treePath = treePathByBasePath.get(walked.relPath) ?? walked.relPath;
    const inTree = extractWorkingTreeFile(deps, scope.workTree, treePath, tree.context);
    return isWalkedReviewFile(inTree) ? [...atBase, ...(inTree.packageQualifiedNames ?? [])] : atBase;
  };
  const importsAtBase = new Map<string, BaseImportReading[]>();
  const importsWithoutTarget: { extraction: FileExtraction; callerImports: FileExtraction["imports"] }[] = [];
  for (const { walked } of sources) {
    const callerImports = walked.imports;
    const packageQualifiedNames = packageNamesUsedInTree(walked);
    const readings: BaseImportReading[] = [];
    importsAtBase.set(walked.relPath, readings);
    for (const extraction of splitByImport(walked)) {
      const edges = resolveImport(extraction, { ...context, callerImports });
      if (edges.length === 0) {
        if (!namesItsOwnFile(extraction, (sibling) => resolveImport(sibling, { ...context, callerImports }))) {
          importsWithoutTarget.push({ extraction, callerImports });
        }
        continue;
      }
      const treeTargets = new Set(
        resolveImport({ ...extraction, packageQualifiedNames }, { ...tree.context, callerImports }).map(
          (edge) => edge.targetRelPath,
        ),
      );
      readings.push(...edges.map((edge) => ({ edge, treeTargets })));
    }
  }

  // An import that named a file before it existed is judged by path, so its
  // breach is as old as the import. Only these imports see the created files:
  // one that had a target is judged by that target.
  const createdFiles = new Set([...changedPaths].filter((path) => !changedAtBase.has(path) && tree.fileExists(path)));
  const walkedCreated =
    importsWithoutTarget.length === 0 && renamedFrom.size === 0
      ? []
      : [...createdFiles]
          .filter(isCodegraphPath)
          .map((relPath) => extractWorkingTreeFile(deps, scope.workTree, relPath, tree.context))
          .filter(isWalkedReviewFile);
  if (createdFiles.size > 0 && importsWithoutTarget.length > 0) {
    const contextWithCreated = contextOver(
      (relPath) => createdFiles.has(relPath) || fileExistsAtBase(relPath),
      [...walkedAtBase, ...walkedCreated],
    );
    for (const { extraction, callerImports } of importsWithoutTarget) {
      const edges = resolveImport(extraction, { ...contextWithCreated, callerImports });
      importsAtBase
        .get(extraction.relPath)
        ?.push(...edges.map((edge) => ({ edge, treeTargets: new Set([edge.targetRelPath]) })));
    }
  }
  const movedFilesBehind = new Map(
    walkedCreated.map((created) => {
      const { edges } = resolveReviewFileEdges(deps, scope.workTree, created, tree.context);
      const movedFrom = edges
        .filter((edge) => !edge.withoutImportText)
        .flatMap((edge) => renamedFrom.get(edge.targetRelPath) ?? []);
      return [created.relPath, new Set(movedFrom)] as const;
    }),
  );
  return { edgesAtBase: new ReviewEdgeOverlay(sources.map(({ read }) => read)), importsAtBase, movedFilesBehind };
}

/** The extraction once per reference its file edges come from, each holding that one alone. */
function splitByImport(extraction: FileExtraction): FileExtraction[] {
  const withoutImports: FileExtraction = {
    ...extraction,
    imports: [],
    typeOnlyImports: undefined,
    classAncestors: undefined,
    classPrependedAncestors: undefined,
  };
  const splitAncestors = (field: "classAncestors" | "classPrependedAncestors"): FileExtraction[] =>
    Object.entries(extraction[field] ?? {}).flatMap(([owner, ancestors]) =>
      ancestors.map((ancestor) => ({ ...withoutImports, [field]: { [owner]: [ancestor] } })),
    );
  return [
    ...extraction.imports.map((imported) => ({ ...withoutImports, imports: [imported] })),
    ...(extraction.typeOnlyImports ?? []).map((imported) => ({ ...withoutImports, typeOnlyImports: [imported] })),
    ...splitAncestors("classAncestors"),
    ...splitAncestors("classPrependedAncestors"),
  ];
}

/**
 * Whether an import without an edge named the importing file itself: a self-edge
 * is dropped, so it looks like no target at all. A file beside it asks the same.
 */
function namesItsOwnFile(
  extraction: FileExtraction,
  resolveFrom: (sibling: FileExtraction) => readonly ReviewFileEdge[],
): boolean {
  const { relPath } = extraction;
  const sibling = join(dirname(relPath), `sibling-of-${basename(relPath)}`);
  return resolveFrom({ ...extraction, relPath: sibling }).some((edge) => edge.targetRelPath === relPath);
}

/** Which of the paths the commit holds; an empty file is one of them. */
async function pathsHeldAt(
  commit: string,
  { toplevel, prefix }: MergeBaseSources,
  relPaths: Iterable<string>,
): Promise<ReadonlySet<string>> {
  const held = new Set<string>();
  const oids = createCatFileBatchCheck(toplevel);
  try {
    for (const relPath of relPaths) {
      if ((await oids.check(`${commit}:${gitPathFromRoot(relPath, prefix)}`)) !== null) held.add(relPath);
    }
  } finally {
    await oids.close();
  }
  return held;
}

/** The changed files' base texts, walked. */
async function walkChangedFilesAtBase(
  scope: Pick<DiffScopeRead, "mergeBase">,
  deps: ReviewEdgeExtractionDeps,
  { toplevel, prefix, walkedByBasePath }: MergeBaseSources,
  context: ReviewEdgeReadContext,
  relPaths: readonly string[],
): Promise<FileExtraction[]> {
  const extractions: FileExtraction[] = [];
  const blobs = createCatFileBatch(toplevel);
  try {
    for (const relPath of relPaths) {
      const walked =
        walkedByBasePath.get(relPath) ??
        extractReviewFile(deps, relPath, await blobs.read(scope.mergeBase, gitPathFromRoot(relPath, prefix)), context);
      if (isWalkedReviewFile(walked)) extractions.push(walked);
    }
  } finally {
    await blobs.close();
  }
  return extractions;
}
