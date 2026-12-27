/**
 * The symbol table one diff-scoped review resolves file edges against (bd
 * tea-rags-mcp-vdhjc). During indexing a language's `resolveFileEdges` reads a
 * RUN-GLOBAL table pass 1 built over every file; a review walks only the
 * diff's files, so it rebuilds that table from what the index persisted — the
 * same two reads the codegraph pool's cold-start hydration makes
 * (`hydrateCodegraphSymbolTable`): every `cg_symbols` definition and every
 * file of the graph's file table (symbol-free files are members too, bd
 * tea-rags-mcp-o7ifx) — and then overlays the working tree on it:
 *
 * - a touched code file the tree holds is a member, one it lost is not (its
 *   definitions leave with it), and one the codegraph index excludes never is;
 * - a reviewed file's definitions are the ones its tree text declares, not the
 *   index's, and so are those of a touched file whose stored pass-1 row file
 *   edges read;
 * - on the base side's second read only, a touched file's definitions are the
 *   ones its BASE blob declared (bd tea-rags-mcp-slsia).
 *
 * The read goes through the review's `GraphDbClient` handle, so a daemon-held
 * database answers through the daemon like every other review read.
 *
 * Hydrating every row rather than a per-import query is deliberate: the
 * resolvers ask synchronously (`GlobalSymbolTable` is a sync port) and Ruby's
 * chain asks by fully-qualified AND short name, so the set of rows a file needs
 * is not known before resolving it. One bulk read per review, shared by every
 * section that walks the diff.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

import type {
  CodegraphPass1FileAggregates,
  FileExtraction,
  GlobalSymbolTable,
  GraphDbClient,
  RelPath,
  SymbolDefinition,
} from "../../../contracts/types/codegraph.js";
import {
  buildCodegraphExclusionFilter,
  CODEGRAPH_LANGUAGE_BY_EXTENSION,
  type InMemoryExtractionContext,
} from "../../../domains/trajectory/codegraph/index.js";
import {
  buildFileEdgeRunMaps,
  fileEdgeRowLanguages,
  InMemoryGlobalSymbolTable,
  symbolDefinitionsOf,
  type FileEdgeRunMaps,
} from "../../../domains/trajectory/codegraph/symbols/index.js";
import {
  creatableLanguages,
  extractWorkingTreeFile,
  isWalkedReviewFile,
  type ReviewEdgeExtractionDeps,
} from "./review-edge-overlay.js";

/** The index's persisted codegraph rows a review's table is hydrated from. */
export interface IndexedSymbolRows {
  /** Every definition `cg_symbols` holds. */
  readonly definitions: readonly SymbolDefinition[];
  /** Every file of the graph's file table, symbol-free ones included. */
  readonly files: readonly RelPath[];
  /** The stored pass-1 rows the diff's languages read; absent when none reads any ({@link withFileEdgePass1Rows}). */
  readonly pass1Rows?: readonly CodegraphPass1FileAggregates[];
}

/** The rows, or why the index could not supply them — never an empty stand-in. */
export type IndexedSymbolRowsRead = { readonly rows: IndexedSymbolRows } | { readonly unavailable: string };

/** The graph reads the hydration needs — the pool's cold-start pair. */
export type IndexedSymbolRowsGraphDb = Pick<GraphDbClient, "listAllSymbols" | "listFileContentHashes">;

/**
 * Reads the index's definitions and file set. `undefined` graph (no codegraph
 * database), a failed read, or a graph holding no file all answer
 * `unavailable` with the cause: an empty table would read as "the project
 * holds nothing" and silently drop every table-resolved edge.
 */
export async function readIndexedSymbolRows(
  graphDb: IndexedSymbolRowsGraphDb | undefined,
): Promise<IndexedSymbolRowsRead> {
  if (graphDb === undefined) return { unavailable: "the collection has no codegraph database" };
  try {
    const [definitions, fileRows] = await Promise.all([graphDb.listAllSymbols(), graphDb.listFileContentHashes()]);
    if (fileRows.length === 0) return { unavailable: "the codegraph database holds no file — the index is not built" };
    return { rows: { definitions, files: fileRows.map((row) => row.relPath) } };
  } catch (error) {
    return {
      unavailable: `reading the indexed symbol table failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * The read with the pass-1 rows that file edges of the reviewed files' languages
 * depend on (bd tea-rags-mcp-d9z2r). A diff in no such language costs no read.
 * A failed read makes the whole answer unavailable: edges resolved without the
 * rows would read as edges the change removed.
 */
export async function withFileEdgePass1Rows(
  indexedSymbols: IndexedSymbolRowsRead,
  graphDb: Pick<GraphDbClient, "listPass1Aggregates"> | undefined,
  reviewedPaths: Iterable<string>,
): Promise<IndexedSymbolRowsRead> {
  if ("unavailable" in indexedSymbols || graphDb === undefined) return indexedSymbols;
  const languages = fileEdgeRowLanguages(codegraphLanguagesOf(reviewedPaths));
  if (languages.length === 0) return indexedSymbols;
  try {
    const pass1Rows = await graphDb.listPass1Aggregates({ kind: "languages", languages });
    return { rows: { ...indexedSymbols.rows, pass1Rows } };
  } catch (error) {
    return {
      unavailable: `reading the indexed pass-1 rows failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** The working tree a review's table is overlaid with. */
export interface ReviewSymbolTableTreeOverlay {
  workTree: string;
  /** Every path the change touches (`DiffScopeRead.touchedFiles`). */
  touchedFiles: ReadonlySet<string>;
  /**
   * The reviewed files as the tree holds them, and the {@link extractTouchedRowFiles}
   * beside them — their definitions replace the index's.
   */
  treeExtractions: readonly FileExtraction[];
  /**
   * Touched files as the diff BASE held them (bd tea-rags-mcp-slsia), each
   * extraction carrying the TREE path its base blob became — their definitions
   * replace the tree's. Only the base side's second read passes them: a base
   * text naming a constant the change renamed resolves to the file that
   * defined it at the base.
   */
  baseExtractions?: readonly FileExtraction[];
  /** Which paths the index can hold ({@link reviewGraphFileAdmission}). Absent → every codegraph path. */
  isGraphFile?: (relPath: string) => boolean;
}

/** The index's rows hydrated into a fresh table, the working tree overlaid on it. */
export function buildReviewSymbolTable(
  rows: IndexedSymbolRows,
  overlay: ReviewSymbolTableTreeOverlay,
): GlobalSymbolTable {
  const { isGraphFile = isCodegraphPath } = overlay;
  const table = new InMemoryGlobalSymbolTable();
  table.hydrate([...rows.definitions]);
  table.hydrateFiles(rows.files);
  for (const relPath of overlay.touchedFiles) {
    if (!existsSync(join(overlay.workTree, relPath))) table.removeFile(relPath);
    else if (isGraphFile(relPath)) table.hydrateFiles([relPath]);
  }
  for (const extraction of [...overlay.treeExtractions, ...(overlay.baseExtractions ?? [])]) {
    if (isGraphFile(extraction.relPath)) table.upsertFile(extraction.relPath, symbolDefinitionsOf(extraction));
  }
  return table;
}

/**
 * The run-global maps beside {@link buildReviewSymbolTable}'s table; undefined
 * when no rows were read. No touched file keeps its stored row: one that could
 * not be walked contributes nothing.
 */
export function buildReviewFileEdgeRunMaps(
  { pass1Rows }: IndexedSymbolRows,
  {
    touchedFiles,
    treeExtractions,
    baseExtractions = [],
    isGraphFile = isCodegraphPath,
  }: Omit<ReviewSymbolTableTreeOverlay, "workTree">,
): FileEdgeRunMaps | undefined {
  if (pass1Rows === undefined) return undefined;
  return buildFileEdgeRunMaps(pass1Rows, {
    replacedPaths: touchedFiles,
    extractions: [...treeExtractions, ...baseExtractions].filter(({ relPath }) => isGraphFile(relPath)),
  });
}

/**
 * The touched files outside the review, walked where file edges read a stored
 * row of their language: the row describes the text before the change. Only the
 * table and the maps take them; the review judges its own files.
 */
export function extractTouchedRowFiles(
  {
    rows,
    workTree,
    files,
    touchedFiles,
    isGraphFile,
  }: {
    rows: IndexedSymbolRows;
    workTree: string;
    files: readonly string[];
    touchedFiles: ReadonlySet<string>;
    isGraphFile: (relPath: string) => boolean;
  },
  deps: ReviewEdgeExtractionDeps,
  context: InMemoryExtractionContext,
): FileExtraction[] {
  if (rows.pass1Rows === undefined) return [];
  const reviewed = new Set(files);
  return [...touchedFiles]
    .filter((relPath) => !reviewed.has(relPath) && isGraphFile(relPath))
    .filter((relPath) => fileEdgeRowLanguages(codegraphLanguagesOf([relPath])).length > 0)
    .map((relPath) => extractWorkingTreeFile(deps, workTree, relPath, context))
    .filter(isWalkedReviewFile);
}

/** The merge-base a review's table is rebuilt for. */
export interface ReviewSymbolTableBaseOverlay {
  /** Every path the change touches, both sides of its moves included. */
  changedPaths: Iterable<string>;
  /** The base's file set, plus the files the change created when an import that found nothing asks. */
  projectFileExists: (relPath: string) => boolean;
  /** The changed files of that set: the base's texts at their base paths, a created file's tree text. */
  extractions: readonly FileExtraction[];
  /** Which paths the index can hold ({@link reviewGraphFileAdmission}). Absent → every codegraph path. */
  isGraphFile?: (relPath: string) => boolean;
}

/**
 * The index's rows with every changed path answered by the merge-base instead,
 * so the result does not depend on which side of the change was indexed.
 */
export function buildBaseSymbolTable(
  rows: IndexedSymbolRows,
  { changedPaths, projectFileExists, extractions, isGraphFile = isCodegraphPath }: ReviewSymbolTableBaseOverlay,
): GlobalSymbolTable {
  const table = new InMemoryGlobalSymbolTable();
  table.hydrate([...rows.definitions]);
  table.hydrateFiles(rows.files);
  for (const relPath of changedPaths) {
    table.removeFile(relPath);
    if (projectFileExists(relPath) && isGraphFile(relPath)) table.hydrateFiles([relPath]);
  }
  for (const extraction of extractions) {
    if (isGraphFile(extraction.relPath)) table.upsertFile(extraction.relPath, symbolDefinitionsOf(extraction));
  }
  return table;
}

/** The run-global maps beside {@link buildBaseSymbolTable}'s table; undefined when no rows were read. */
export function buildBaseFileEdgeRunMaps(
  { pass1Rows }: IndexedSymbolRows,
  {
    changedPaths,
    extractions,
    isGraphFile = isCodegraphPath,
  }: Pick<ReviewSymbolTableBaseOverlay, "changedPaths" | "extractions" | "isGraphFile">,
): FileEdgeRunMaps | undefined {
  return pass1Rows === undefined
    ? undefined
    : buildFileEdgeRunMaps(pass1Rows, {
        replacedPaths: changedPaths,
        extractions: extractions.filter(({ relPath }) => isGraphFile(relPath)),
      });
}

/** The codegraph languages of these paths, by extension. */
export function codegraphLanguagesOf(relPaths: Iterable<string>): ReadonlySet<string> {
  const languages = new Set<string>();
  for (const relPath of relPaths) {
    if (isCodegraphPath(relPath)) {
      languages.add(CODEGRAPH_LANGUAGE_BY_EXTENSION[relPath.slice(relPath.lastIndexOf("."))]);
    }
  }
  return languages;
}

/**
 * Which paths an index run admits to the graph: a codegraph language's, minus
 * the provider's own exclusion (tests, generated files, language globs, custom
 * patterns). An excluded file the change touched must answer no import.
 */
export function reviewGraphFileAdmission(
  { languageFactory, exclusion }: Pick<ReviewEdgeExtractionDeps, "languageFactory" | "exclusion">,
  workTree: string,
): (relPath: string) => boolean {
  const excluded = buildCodegraphExclusionFilter(
    exclusion ?? { customPatterns: [] },
    creatableLanguages(languageFactory),
  );
  return (relPath) => isCodegraphPath(relPath) && !excluded.ignores(relPath, workTree);
}

/** Whether a codegraph language walks this path — the index's file table holds no other. */
export function isCodegraphPath(relPath: string): boolean {
  const dot = relPath.lastIndexOf(".");
  return dot !== -1 && CODEGRAPH_LANGUAGE_BY_EXTENSION[relPath.slice(dot)] !== undefined;
}
