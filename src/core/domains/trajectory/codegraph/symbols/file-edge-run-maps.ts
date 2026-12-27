/**
 * The run-global maps a file edge can depend on, for a reader that holds the
 * stored pass-1 rows and no `CodegraphRunState` (bd tea-rags-mcp-d9z2r): a diff
 * review walks the changed files alone, and an import is often answered by a
 * fact of a file it did not walk.
 */

import { createIdentifierRecord } from "../../../../contracts/identifier-record.js";
import type {
  CallContext,
  CodegraphPass1FileAggregates,
  FileExtraction,
} from "../../../../contracts/types/codegraph.js";
import { languagesReadWith } from "./language-family-record.js";
import { buildPass1Aggregates } from "./pass1-aggregates.js";

/** The maps, as every `CallContext` of an index run carries them. */
export type FileEdgeRunMaps = Pick<
  CallContext,
  "buildConstraintsByFile" | "moduleReexports" | "packageDeclarationsByFile" | "typeDeclarations"
>;

/**
 * By language, the maps its `resolveFileEdges` reads. A resolver that starts to
 * read one more run-global map there needs it here, or a review loses the edge:
 * `file-edge-run-maps.test.ts` records what every forwarding facade reads, and
 * the maps Ruby reads that are left out here on purpose: a known difference.
 */
export const FILE_EDGE_RUN_MAPS_BY_LANGUAGE: ReadonlyMap<string, readonly (keyof FileEdgeRunMaps)[]> = new Map([
  ["go", ["buildConstraintsByFile"]],
  ["java", ["packageDeclarationsByFile"]],
  ["kotlin", ["packageDeclarationsByFile"]],
  ["rust", ["moduleReexports", "typeDeclarations"]],
]);

/** The languages whose stored rows the file edges of `languages` read; empty when none needs any. */
export function fileEdgeRowLanguages(languages: Iterable<string>): string[] {
  return languagesReadWith([...languages].filter((language) => FILE_EDGE_RUN_MAPS_BY_LANGUAGE.has(language)));
}

/**
 * The maps over the stored rows, with `replacedPaths` answered by `extractions`
 * alone: a walked file replaces its row, and a replaced path nobody walked
 * contributes nothing. Of two extractions of one path the last stands.
 */
export function buildFileEdgeRunMaps(
  rows: readonly CodegraphPass1FileAggregates[],
  { replacedPaths, extractions }: { replacedPaths: Iterable<string>; extractions: readonly FileExtraction[] },
): FileEdgeRunMaps {
  const rowsByPath = new Map(rows.map((row) => [row.relPath, row]));
  for (const relPath of replacedPaths) rowsByPath.delete(relPath);
  for (const extraction of extractions) {
    const row = buildPass1Aggregates(extraction, []);
    if (row === undefined) rowsByPath.delete(extraction.relPath);
    else rowsByPath.set(extraction.relPath, row);
  }
  const buildConstraintsByFile: Record<
    string,
    NonNullable<CodegraphPass1FileAggregates["buildConstraint"]>
  > = createIdentifierRecord();
  const moduleReexports: Record<
    string,
    NonNullable<CodegraphPass1FileAggregates["moduleReexports"]>
  > = createIdentifierRecord();
  const packageDeclarationsByFile: Record<
    string,
    NonNullable<CodegraphPass1FileAggregates["packageDeclaration"]>
  > = createIdentifierRecord();
  const typeDeclarations: Record<
    string,
    NonNullable<CodegraphPass1FileAggregates["typeDeclarations"]>
  > = createIdentifierRecord();
  for (const [relPath, row] of rowsByPath) {
    if (row.buildConstraint !== undefined) buildConstraintsByFile[relPath] = row.buildConstraint;
    if (row.moduleReexports !== undefined) moduleReexports[relPath] = row.moduleReexports;
    if (row.packageDeclaration !== undefined) packageDeclarationsByFile[relPath] = row.packageDeclaration;
    if (row.typeDeclarations !== undefined) typeDeclarations[relPath] = row.typeDeclarations;
  }
  return { buildConstraintsByFile, moduleReexports, packageDeclarationsByFile, typeDeclarations };
}
