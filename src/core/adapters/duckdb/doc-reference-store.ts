/**
 * The doc reference store (bd tea-rags-mcp-kv08a) — `cg_doc_files`,
 * `cg_doc_edges`, `cg_doc_broken`, `cg_doc_resolution_keys` (bd
 * tea-rags-mcp-2ni6t, keyless like the edges) and the singleton `cg_doc_meta`.
 *
 * Rows are replaced PER DOC FILE, never wholesale: a doc file's edges are a
 * function of its own content (plus the symbol fingerprint the meta row
 * guards), so an incremental completion replaces exactly the doc files it
 * re-extracted and leaves the rest standing — the per-file pattern of
 * `DuckDbTemporalSymbolCommitStore`.
 *
 * The two keyed tables (`cg_doc_files.rel_path`, `cg_doc_meta.id`) are written
 * through `applyScopedRowDiff`, never as a delete plus a re-insert of the same
 * key in one transaction: that shape turns any failed commit into a native
 * abort of the daemon (see `DuckDbGraphSession#applyScopedRowDiff`). The edge
 * and broken tables are keyless, so a scoped DELETE + insert is safe there.
 */

import type {
  CodegraphDocReferenceStore,
  DocBrokenReferenceRow,
  DocReferenceEdgeRow,
  DocReferenceFileRow,
  DocReferenceFileWrite,
  DocReferenceKind,
  DocReferenceMeta,
  DocReferencePage,
  DocReferenceResolution,
  DocReferenceSummary,
  DocResolutionKeyRow,
} from "../../contracts/types/codegraph.js";
import type { DuckDbGraphSession } from "./graph-session.js";
import { placeholders } from "./sql-binding.js";

/** The singleton key of `cg_doc_meta`. */
const DOC_META_ID = 1;

const EDGE_COLUMNS = [
  "doc_rel_path",
  "section_start",
  "section_end",
  "heading_path",
  "kind",
  "mention",
  "target_symbol_id",
  "target_rel_path",
  "resolution",
] as const;

const RESOLUTION_KEY_COLUMNS = ["doc_rel_path", "resolution_key", "answer_digest"] as const;

const BROKEN_COLUMNS = ["doc_rel_path", "section_start", "section_end", "heading_path", "kind", "mention"] as const;

/** Stable page order: doc file, then section, then the remaining columns as tie-breakers. */
const EDGE_ORDER = "doc_rel_path, section_start, section_end, kind, mention, target_rel_path, target_symbol_id";
const BROKEN_ORDER = "doc_rel_path, section_start, section_end, kind, mention";

/** Raw `cg_doc_broken` row as read back. */
interface CgDocBrokenRow {
  doc_rel_path: string;
  section_start: number;
  section_end: number;
  heading_path: string;
  kind: string;
  mention: string;
}

/** Raw `cg_doc_edges` row as read back. */
interface CgDocEdgesRow extends CgDocBrokenRow {
  target_symbol_id: string | null;
  target_rel_path: string;
  resolution: string;
}

function edgeCells(e: DocReferenceEdgeRow): unknown[] {
  return [
    e.docRelPath,
    e.sectionStart,
    e.sectionEnd,
    JSON.stringify(e.headingPath),
    e.kind,
    e.mention,
    e.targetSymbolId,
    e.targetRelPath,
    e.resolution,
  ];
}

function brokenCells(b: DocBrokenReferenceRow): unknown[] {
  return [b.docRelPath, b.sectionStart, b.sectionEnd, JSON.stringify(b.headingPath), b.kind, b.mention];
}

function fromBrokenRow(r: CgDocBrokenRow): DocBrokenReferenceRow {
  return {
    docRelPath: r.doc_rel_path,
    sectionStart: Number(r.section_start),
    sectionEnd: Number(r.section_end),
    headingPath: JSON.parse(r.heading_path) as string[],
    kind: r.kind as DocReferenceKind,
    mention: r.mention,
  };
}

function fromEdgeRow(r: CgDocEdgesRow): DocReferenceEdgeRow {
  return {
    ...fromBrokenRow(r),
    targetSymbolId: r.target_symbol_id,
    targetRelPath: r.target_rel_path,
    resolution: r.resolution as DocReferenceResolution,
  };
}

export class DuckDbDocReferenceStore implements CodegraphDocReferenceStore {
  constructor(private readonly session: DuckDbGraphSession) {}

  /**
   * Replace every row of each listed doc file, in one transaction. Doc files
   * not named in the batch are untouched. Last write wins for a doc file named
   * twice.
   */
  async replaceDocReferenceFiles(writes: readonly DocReferenceFileWrite[]): Promise<void> {
    if (writes.length === 0) return;
    const byFile = new Map(writes.map((w) => [w.file.relPath, w]));
    const relPaths = [...byFile.keys()];
    await this.session.transaction(async () => {
      await this.deleteRowsOf(relPaths);
      await this.session.applyScopedRowDiff(
        "cg_doc_files",
        "rel_path",
        relPaths,
        ["rel_path"],
        ["content_hash"],
        [...byFile.values()].map((w) => [w.file.relPath, w.file.contentHash]),
      );
      const all = [...byFile.values()];
      await this.session.insertBatched(
        "cg_doc_edges",
        EDGE_COLUMNS,
        all.flatMap((w) => w.edges.map(edgeCells)),
      );
      await this.session.insertBatched(
        "cg_doc_broken",
        BROKEN_COLUMNS,
        all.flatMap((w) => w.broken.map(brokenCells)),
      );
      await this.session.insertBatched(
        "cg_doc_resolution_keys",
        RESOLUTION_KEY_COLUMNS,
        all.flatMap((w) => (w.resolutionKeys ?? []).map((k) => [w.file.relPath, k.resolutionKey, k.answerDigest])),
      );
    });
  }

  /** Drop every row of the named doc files (gone from the corpus). */
  async deleteDocReferenceFiles(relPaths: readonly string[]): Promise<void> {
    if (relPaths.length === 0) return;
    await this.session.transaction(async () => {
      await this.deleteRowsOf(relPaths);
      for (const relPath of relPaths) {
        await this.session.run("DELETE FROM cg_doc_files WHERE rel_path = ?", [relPath]);
      }
    });
  }

  /** Every processed doc file with the hash it was extracted from. */
  async storedDocReferenceFiles(): Promise<DocReferenceFileRow[]> {
    const rows = await this.session.queryAll<{ rel_path: string; content_hash: string }>(
      "SELECT rel_path, content_hash FROM cg_doc_files ORDER BY rel_path",
    );
    return rows.map((r) => ({ relPath: r.rel_path, contentHash: r.content_hash }));
  }

  /** Every stored doc's resolution keys (bd tea-rags-mcp-2ni6t), unordered. */
  async storedDocResolutionKeys(): Promise<DocResolutionKeyRow[]> {
    const rows = await this.session.queryAll<{ doc_rel_path: string; resolution_key: string; answer_digest: string }>(
      "SELECT doc_rel_path, resolution_key, answer_digest FROM cg_doc_resolution_keys",
    );
    return rows.map((r) => ({
      docRelPath: r.doc_rel_path,
      resolutionKey: r.resolution_key,
      answerDigest: r.answer_digest,
    }));
  }

  async readDocReferenceMeta(): Promise<DocReferenceMeta | undefined> {
    const [row] = await this.session.queryAll<{ revision: number; symbol_fingerprint: string; built_at: string }>(
      "SELECT revision, symbol_fingerprint, built_at FROM cg_doc_meta WHERE id = ?",
      [DOC_META_ID],
    );
    if (!row) return undefined;
    return { revision: Number(row.revision), symbolFingerprint: row.symbol_fingerprint, builtAt: row.built_at };
  }

  async writeDocReferenceMeta(meta: DocReferenceMeta): Promise<void> {
    await this.session.transaction(async () => {
      await this.session.applyScopedRowDiff(
        "cg_doc_meta",
        "id",
        [DOC_META_ID],
        ["id"],
        ["revision", "symbol_fingerprint", "built_at"],
        [[DOC_META_ID, meta.revision, meta.symbolFingerprint, meta.builtAt]],
      );
    });
  }

  async docReferencesToSymbols(
    symbolIds: readonly string[],
    limit: number,
  ): Promise<DocReferencePage<DocReferenceEdgeRow>> {
    return this.edgePage("target_symbol_id", symbolIds, limit);
  }

  async docReferencesToFiles(
    relPaths: readonly string[],
    limit: number,
  ): Promise<DocReferencePage<DocReferenceEdgeRow>> {
    return this.edgePage("target_rel_path", relPaths, limit);
  }

  async docBrokenReferences(filter: {
    docRelPaths?: readonly string[];
    limit: number;
  }): Promise<DocReferencePage<DocBrokenReferenceRow>> {
    const { docRelPaths } = filter;
    if (docRelPaths?.length === 0) return { rows: [], total: 0 };
    const where = docRelPaths === undefined ? "" : `WHERE doc_rel_path IN (${placeholders(docRelPaths)})`;
    const params = docRelPaths === undefined ? [] : [...docRelPaths];
    const total = await this.count(`SELECT CAST(count(*) AS INTEGER) AS n FROM cg_doc_broken ${where}`, params);
    const rows = await this.session.queryAll<CgDocBrokenRow>(
      `SELECT ${BROKEN_COLUMNS.join(", ")} FROM cg_doc_broken ${where} ORDER BY ${BROKEN_ORDER} LIMIT ?`,
      [...params, filter.limit],
    );
    return { rows: rows.map(fromBrokenRow), total };
  }

  async docReferenceEdgesOf(filter: {
    docRelPaths: readonly string[];
    limit: number;
  }): Promise<DocReferencePage<DocReferenceEdgeRow>> {
    return this.edgePage("doc_rel_path", filter.docRelPaths, filter.limit);
  }

  async docReferenceSummary(): Promise<DocReferenceSummary> {
    const [row] = await this.session.queryAll<{
      doc_files: number;
      edges: number;
      broken: number;
      broken_doc_files: number;
    }>(
      `SELECT (SELECT CAST(count(*) AS INTEGER) FROM cg_doc_files) AS doc_files,
              (SELECT CAST(count(*) AS INTEGER) FROM cg_doc_edges) AS edges,
              (SELECT CAST(count(*) AS INTEGER) FROM cg_doc_broken) AS broken,
              (SELECT CAST(count(DISTINCT doc_rel_path) AS INTEGER) FROM cg_doc_broken) AS broken_doc_files`,
    );
    return {
      docFiles: Number(row?.doc_files ?? 0),
      edges: Number(row?.edges ?? 0),
      broken: Number(row?.broken ?? 0),
      brokenDocFiles: Number(row?.broken_doc_files ?? 0),
    };
  }

  /** The edge and broken rows of the named doc files — the keyless half of a replace. */
  private async deleteRowsOf(relPaths: readonly string[]): Promise<void> {
    for (const relPath of relPaths) {
      await this.session.run("DELETE FROM cg_doc_edges WHERE doc_rel_path = ?", [relPath]);
      await this.session.run("DELETE FROM cg_doc_broken WHERE doc_rel_path = ?", [relPath]);
      await this.session.run("DELETE FROM cg_doc_resolution_keys WHERE doc_rel_path = ?", [relPath]);
    }
  }

  private async edgePage(
    column: "target_symbol_id" | "target_rel_path" | "doc_rel_path",
    values: readonly string[],
    limit: number,
  ): Promise<DocReferencePage<DocReferenceEdgeRow>> {
    if (values.length === 0) return { rows: [], total: 0 };
    const where = `WHERE ${column} IN (${placeholders(values)})`;
    const total = await this.count(`SELECT CAST(count(*) AS INTEGER) AS n FROM cg_doc_edges ${where}`, [...values]);
    const rows = await this.session.queryAll<CgDocEdgesRow>(
      `SELECT ${EDGE_COLUMNS.join(", ")} FROM cg_doc_edges ${where} ORDER BY ${EDGE_ORDER} LIMIT ?`,
      [...values, limit],
    );
    return { rows: rows.map(fromEdgeRow), total };
  }

  private async count(sql: string, params: unknown[]): Promise<number> {
    const [row] = await this.session.queryAll<{ n: number }>(sql, params);
    return Number(row?.n ?? 0);
  }
}
