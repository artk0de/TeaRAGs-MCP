/**
 * The `get_callers` doc block (bd tea-rags-mcp-kv08a T5): doc sections whose
 * reference edges target the queried symbol — a class or module also its direct
 * members — or the queried file.
 *
 * The block decorates an answer that stands without it: no rows, or a graph
 * that cannot answer (a database built before the doc tables), leaves both
 * keys out, so an answer with no doc rows stays byte-identical to the
 * pre-block shape. One section citing a symbol and several of its members is
 * one row — rows are keyed by (docRelPath, startLine).
 */

import type { DocReferenceEdgeRow, GraphDbClient, RelPath, SymbolId } from "../../../contracts/types/codegraph.js";
import type { DocReferenceRow, DocReferencesField } from "../../public/dto/graph.js";

/** Rows the block carries; `docReferencesTotal` counts the rest. */
export const DOC_REFERENCE_ROW_LIMIT = 5;

/** Member ids a container adds to the symbol query. */
const DOC_REFERENCE_MEMBER_LIMIT = 200;

/** Edges read per query: wide enough that deduplication rarely runs short of the cap. */
const DOC_REFERENCE_EDGE_LIMIT = 200;

type DocReferenceGraph = Pick<
  GraphDbClient,
  "docReferencesToSymbols" | "docReferencesToFiles" | "getContainerMemberSymbolIds"
>;

/** The block for a symbol target: its own edges plus, for a container, its direct members'. */
export async function symbolDocReferencesField(
  graph: DocReferenceGraph,
  symbolId: SymbolId,
): Promise<DocReferencesField> {
  return guardedField(async () => {
    const members = await graph
      .getContainerMemberSymbolIds(symbolId, DOC_REFERENCE_MEMBER_LIMIT)
      .catch((): SymbolId[] => []);
    return graph.docReferencesToSymbols([symbolId, ...members], DOC_REFERENCE_EDGE_LIMIT);
  });
}

/** The block for a file target: the edges linking the file. */
export async function fileDocReferencesField(graph: DocReferenceGraph, relPath: RelPath): Promise<DocReferencesField> {
  return guardedField(async () => graph.docReferencesToFiles([relPath], DOC_REFERENCE_EDGE_LIMIT));
}

async function guardedField(
  read: () => Promise<{ rows: DocReferenceEdgeRow[]; total: number }>,
): Promise<DocReferencesField> {
  let page: { rows: DocReferenceEdgeRow[]; total: number };
  try {
    page = await read();
  } catch {
    return {};
  }
  const sections = distinctSections(page.rows);
  // Every edge was read → the distinct count is exact; a cut read can only
  // bound it by the edge count.
  const total = page.rows.length >= page.total ? sections.length : page.total;
  if (total === 0) return {};
  return { docReferences: sections.slice(0, DOC_REFERENCE_ROW_LIMIT), docReferencesTotal: total };
}

function distinctSections(edges: readonly DocReferenceEdgeRow[]): DocReferenceRow[] {
  const seen = new Set<string>();
  const docReferenceRows: DocReferenceRow[] = [];
  for (const edge of edges) {
    const key = `${edge.docRelPath}\0${String(edge.sectionStart)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    docReferenceRows.push({
      docRelPath: edge.docRelPath,
      headingPath: edge.headingPath,
      startLine: edge.sectionStart,
      endLine: edge.sectionEnd,
      mention: edge.mention,
      resolution: edge.resolution,
    });
  }
  return docReferenceRows;
}
