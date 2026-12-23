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
  DirtyDocSectionRow,
  DocBrokenReferenceGroup,
  DocBrokenReferenceRow,
  DocDriftPageFilter,
  DocReferenceEdgeRow,
  DocReferenceFileRow,
  DocReferenceFileWrite,
  DocReferenceKind,
  DocReferenceMeta,
  DocReferencePage,
  DocReferenceResolution,
  DocReferenceSummary,
  DocResolutionKeyRow,
  DocSectionAcknowledgement,
  DocSectionLocator,
  DocSectionTargetStamp,
  DocTargetHashRow,
  DocTargetSnapshot,
  UncitedDocTargetDeletion,
  UnlinkedDocRow,
} from "../../contracts/types/codegraph.js";
import {
  compileCollectionScope,
  compilePathPatternMatcher,
  type PathPatternMatcher,
} from "../../primitives/paths/index.js";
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

const STAMP_COLUMNS = [
  "doc_rel_path",
  "heading_path",
  "section_ordinal",
  "section_text_hash",
  "target_key",
  "stamped_hash",
] as const;

/**
 * Stable stamp order: doc file, then section identity (the JSON heading path,
 * then the ordinal), then the target. The table holds no line, so a section's
 * line order is the reader's to restore from the doc's edges.
 */
const STAMP_ORDER = "doc_rel_path, heading_path, section_ordinal, target_key";

/** Stable page order: doc file, then section, then the remaining columns as tie-breakers. */
const EDGE_ORDER = "doc_rel_path, section_start, section_end, kind, mention, target_rel_path, target_symbol_id";
const BROKEN_ORDER = "doc_rel_path, section_start, section_end, kind, mention";

/** Snapshots per multi-row anti-join `INSERT`. */
const SNAPSHOT_INSERT_CHUNK = 200;

/**
 * The separator of a doc drift target key (`target-key.ts` owns the format:
 * `symbol\0<relPath>\0<symbolId>`, `file\0<relPath>`, …). The GC binds it as a
 * parameter, never as `chr(0)` in the SQL text (spec §4 rev 3, C2).
 */
const DOC_TARGET_KEY_SEPARATOR = String.fromCharCode(0);

/**
 * The target keys the doc-target GC keeps (spec §4 rev 3), reconstructed from
 * columns, never from keys: every stamp's `target_key`; for a symbol edge its
 * `symbol` and `surface` keys; for a link edge both `file` and, with a
 * non-empty path, `directory` (`cg_doc_edges` stores no dir flag — the
 * superset `edgeTargetKeys` builds); for an env edge its `env` key, never its
 * reading file, which it does not cite; and the `file` baseline of every path a
 * retained symbol, surface or lines key names, which `refreshChangedFiles`
 * compares against. Lines keys are kept by stamps alone. Each `?` is
 * {@link DOC_TARGET_KEY_SEPARATOR}.
 */
const RETAINED_TARGET_KEYS = `
  SELECT target_key FROM cg_doc_section_stamps
  UNION SELECT 'symbol' || ? || target_rel_path || ? || target_symbol_id FROM cg_doc_edges WHERE target_symbol_id IS NOT NULL
  UNION SELECT 'surface' || ? || target_rel_path || ? || target_symbol_id FROM cg_doc_edges WHERE target_symbol_id IS NOT NULL
  UNION SELECT 'file' || ? || target_rel_path FROM cg_doc_edges WHERE kind <> 'env'
  UNION SELECT 'directory' || ? || target_rel_path FROM cg_doc_edges WHERE target_symbol_id IS NULL AND target_rel_path <> '' AND kind <> 'env'
  UNION SELECT 'env' || ? || mention FROM cg_doc_edges WHERE kind = 'env'
  UNION SELECT 'file' || ? || split_part(target_key, ?, 2) FROM cg_doc_section_stamps
         WHERE split_part(target_key, ?, 1) IN ('symbol', 'surface', 'lines')`;

/** The `?` count of {@link RETAINED_TARGET_KEYS}. */
const RETAINED_TARGET_KEY_SEPARATORS = 10;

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

/** Raw `cg_doc_section_stamps` row as read back. */
interface CgDocSectionStampsRow {
  doc_rel_path: string;
  heading_path: string;
  section_ordinal: number;
  section_text_hash: string;
  target_key: string;
  stamped_hash: string;
}

function stampCells(s: DocSectionTargetStamp): unknown[] {
  return [s.docRelPath, JSON.stringify(s.headingPath), s.sectionOrdinal, s.sectionTextHash, s.targetKey, s.stampedHash];
}

function fromStampRow(r: CgDocSectionStampsRow): DocSectionTargetStamp {
  return {
    docRelPath: r.doc_rel_path,
    headingPath: JSON.parse(r.heading_path) as string[],
    sectionOrdinal: Number(r.section_ordinal),
    sectionTextHash: r.section_text_hash,
    targetKey: r.target_key,
    stampedHash: r.stamped_hash,
  };
}

/**
 * The doc-path predicate of a drift audit read: selected by `pathPattern` (the
 * `pathPattern` matcher every tool shares), by no `excludeGlobs` entry and by
 * no `ignoredScopes` route (the project's docDrift.ignore).
 */
export function docPathScope(filter: DocDriftPageFilter): PathPatternMatcher {
  const pathMatcher = compilePathPatternMatcher(filter.pathPattern);
  const excluded = [
    ...filter.excludeGlobs
      .map((glob) => compilePathPatternMatcher(glob))
      .filter((m): m is PathPatternMatcher => m !== undefined),
    ...(filter.ignoredScopes ?? []).map(compileCollectionScope),
  ];
  return (docRelPath) => (pathMatcher?.(docRelPath) ?? true) && !excluded.some((isMatch) => isMatch(docRelPath));
}

/** The `offset`/`limit` page of an already scoped, ordered list, with its total. */
function pageOf<Row>(rows: Row[], filter: DocDriftPageFilter): DocReferencePage<Row> {
  return { rows: rows.slice(filter.offset, filter.offset + filter.limit), total: rows.length };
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
      await this.session.insertBatched(
        "cg_doc_section_stamps",
        STAMP_COLUMNS,
        all.flatMap((w) => (w.sectionStamps ?? []).map((s) => stampCells({ ...s, docRelPath: w.file.relPath }))),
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

  /** Every stored doc's resolution keys (bd tea-rags-mcp-2ni6t), all or of one key kind, unordered. */
  async storedDocResolutionKeys(kind?: string): Promise<DocResolutionKeyRow[]> {
    const rows = await this.session.queryAll<{ doc_rel_path: string; resolution_key: string; answer_digest: string }>(
      `SELECT doc_rel_path, resolution_key, answer_digest FROM cg_doc_resolution_keys
        ${kind === undefined ? "" : "WHERE starts_with(resolution_key, ?)"}`,
      kind === undefined ? [] : [kind + DOC_TARGET_KEY_SEPARATOR],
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
    return this.edgePage("target_rel_path", relPaths, limit, "AND kind <> 'env'");
  }

  async docReferencesMentioning(mentions: readonly string[]): Promise<DocReferenceEdgeRow[]> {
    if (mentions.length === 0) return [];
    const rows = await this.session.queryAll<CgDocEdgesRow>(
      `SELECT ${EDGE_COLUMNS.join(", ")} FROM cg_doc_edges WHERE mention IN (${placeholders(mentions)}) ORDER BY ${EDGE_ORDER}`,
      [...mentions],
    );
    return rows.map(fromEdgeRow);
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

  /** The stored section target stamps (bd tea-rags-mcp-ltqx3), all or of the named docs. */
  async storedDocSectionStamps(docRelPaths?: readonly string[]): Promise<DocSectionTargetStamp[]> {
    if (docRelPaths?.length === 0) return [];
    const where = docRelPaths === undefined ? "" : `WHERE doc_rel_path IN (${placeholders(docRelPaths)})`;
    const rows = await this.session.queryAll<CgDocSectionStampsRow>(
      `SELECT ${STAMP_COLUMNS.join(", ")} FROM cg_doc_section_stamps ${where} ORDER BY ${STAMP_ORDER}`,
      docRelPaths === undefined ? [] : [...docRelPaths],
    );
    return rows.map(fromStampRow);
  }

  /**
   * Set the given target hashes and drop the removed keys, in one transaction.
   * A key in both lists keeps its new hash; a key named twice keeps the last.
   */
  async replaceDocTargetHashes(rows: readonly DocTargetHashRow[], removedKeys: readonly string[]): Promise<void> {
    const byKey = new Map(rows.map((r) => [r.targetKey, r.targetHash]));
    const dropped = [...new Set([...removedKeys, ...byKey.keys()])];
    if (dropped.length === 0) return;
    await this.session.transaction(async () => {
      await this.session.run(
        `DELETE FROM cg_doc_target_hashes WHERE target_key IN (${placeholders(dropped)})`,
        dropped,
      );
      await this.session.insertBatched(
        "cg_doc_target_hashes",
        ["target_key", "target_hash"],
        [...byKey].map(([targetKey, targetHash]) => [targetKey, targetHash]),
      );
    });
  }

  /** The current target hashes, all or of the named keys, by key. */
  async listDocTargetHashes(keys?: readonly string[]): Promise<DocTargetHashRow[]> {
    if (keys?.length === 0) return [];
    const where = keys === undefined ? "" : `WHERE target_key IN (${placeholders(keys)})`;
    const rows = await this.session.queryAll<{ target_key: string; target_hash: string }>(
      `SELECT target_key, target_hash FROM cg_doc_target_hashes ${where} ORDER BY target_key`,
      keys === undefined ? [] : [...keys],
    );
    return rows.map((r) => ({ targetKey: r.target_key, targetHash: r.target_hash }));
  }

  /** Insert the snapshots whose hash is not stored yet, in one transaction; a stored hash keeps its lines. */
  async writeDocTargetSnapshots(snapshots: readonly DocTargetSnapshot[]): Promise<void> {
    if (snapshots.length === 0) return;
    await this.session.transaction(async () => this.insertAbsentSnapshots(snapshots));
  }

  /** The stored snapshots of the named hashes, by hash; an unknown hash is absent. */
  async readDocTargetSnapshots(hashes: readonly string[]): Promise<DocTargetSnapshot[]> {
    if (hashes.length === 0) return [];
    const rows = await this.session.queryAll<{ hash: string; lines: string[] }>(
      `SELECT hash, lines FROM cg_doc_target_snapshots WHERE hash IN (${placeholders(hashes)}) ORDER BY hash`,
      [...hashes],
    );
    return rows.map((r) => ({ hash: r.hash, lines: [...r.lines] }));
  }

  /** Every stored snapshot hash, in order — the hash column only. */
  async listDocTargetSnapshotHashes(): Promise<string[]> {
    const rows = await this.session.queryAll<{ hash: string }>(
      "SELECT hash FROM cg_doc_target_snapshots ORDER BY hash",
    );
    return rows.map((r) => r.hash);
  }

  /**
   * The doc-target GC (spec §4 rev 3), two set-based DELETEs in one transaction:
   * target hashes no stamp cites and no stored edge reconstructs (see
   * {@link RETAINED_TARGET_KEYS}), then snapshots no stamp and no retained
   * target hash points at. A second run deletes nothing.
   */
  async deleteUncitedDocTargets(): Promise<UncitedDocTargetDeletion> {
    const keyParams = Array.from({ length: RETAINED_TARGET_KEY_SEPARATORS }, () => DOC_TARGET_KEY_SEPARATOR);
    const uncitedTargets = `FROM cg_doc_target_hashes WHERE target_key NOT IN (${RETAINED_TARGET_KEYS})`;
    const unreferencedSnapshots = `FROM cg_doc_target_snapshots WHERE hash NOT IN (
        SELECT stamped_hash FROM cg_doc_section_stamps UNION SELECT target_hash FROM cg_doc_target_hashes)`;
    return this.session.transaction(async () => {
      const targetHashes = await this.count(`SELECT CAST(count(*) AS INTEGER) AS n ${uncitedTargets}`, keyParams);
      if (targetHashes > 0) await this.session.run(`DELETE ${uncitedTargets}`, keyParams);
      const snapshots = await this.count(`SELECT CAST(count(*) AS INTEGER) AS n ${unreferencedSnapshots}`, []);
      if (snapshots > 0) await this.session.run(`DELETE ${unreferencedSnapshots}`, []);
      return { targetHashes, snapshots };
    });
  }

  /**
   * Rewrite each named section's stamps with its targets' current hashes, in
   * one transaction. A stamp whose target has no current hash keeps its stamp;
   * a locator naming no stamped section is reported `unknown`, not touched.
   * A key in `targetHashOverrides` is stamped with its override, whatever the
   * current hash (bd tea-rags-mcp-31pvm).
   */
  async acknowledgeDocSections(
    sections: readonly DocSectionLocator[],
    targetHashOverrides: readonly DocTargetHashRow[] = [],
  ): Promise<DocSectionAcknowledgement> {
    return this.acknowledgeDocSectionsWithSnapshots(sections, targetHashOverrides, []);
  }

  /**
   * {@link acknowledgeDocSections} that also writes the snapshots of the hashes
   * it stamps, in the SAME transaction (bd tea-rags-mcp-bwilt.2, spec §4 race):
   * a tree ack's snapshot is cited by its stamp alone, so the GC must see the
   * snapshot and the stamp together or neither. Snapshots go first, so a failed
   * stamp write rolls both back.
   */
  async acknowledgeDocSectionsWithSnapshots(
    sections: readonly DocSectionLocator[],
    targetHashOverrides: readonly DocTargetHashRow[],
    snapshots: readonly DocTargetSnapshot[],
  ): Promise<DocSectionAcknowledgement> {
    const outcome: DocSectionAcknowledgement = { sections: 0, stamps: 0, unknown: [] };
    const overrides = new Map(targetHashOverrides.map((row) => [row.targetKey, row.targetHash]));
    const overridden = [...overrides.keys()];
    const notOverridden = overridden.length === 0 ? "" : ` AND s.target_key NOT IN (${placeholders(overridden)})`;
    await this.session.transaction(async () => {
      await this.insertAbsentSnapshots(snapshots);
      for (const locator of sections) {
        const ordinalScope = locator.sectionOrdinal === undefined ? "" : " AND s.section_ordinal = ?";
        const scope = `s.doc_rel_path = ? AND s.heading_path = ?${ordinalScope}`;
        const params: unknown[] = [locator.docRelPath, JSON.stringify(locator.headingPath)];
        if (locator.sectionOrdinal !== undefined) params.push(locator.sectionOrdinal);
        const overriddenStamps = overridden.length === 0 ? "" : ` OR s.target_key IN (${placeholders(overridden)})`;
        const [found] = await this.session.queryAll<{ sections: number; stamps: number }>(
          `SELECT CAST(count(DISTINCT s.section_ordinal) AS INTEGER) AS sections,
                  CAST(count(CASE WHEN t.target_key IS NOT NULL${overriddenStamps} THEN 1 END) AS INTEGER) AS stamps
             FROM cg_doc_section_stamps s LEFT JOIN cg_doc_target_hashes t ON t.target_key = s.target_key
            WHERE ${scope}`,
          [...overridden, ...params],
        );
        if (Number(found?.sections ?? 0) === 0) {
          outcome.unknown.push(locator);
          continue;
        }
        await this.session.run(
          `UPDATE cg_doc_section_stamps AS s SET stamped_hash = t.target_hash
             FROM cg_doc_target_hashes AS t WHERE t.target_key = s.target_key AND ${scope}${notOverridden}`,
          [...params, ...overridden],
        );
        for (const [targetKey, targetHash] of overrides) {
          await this.session.run(
            `UPDATE cg_doc_section_stamps AS s SET stamped_hash = ? WHERE s.target_key = ? AND ${scope}`,
            [targetHash, targetKey, ...params],
          );
        }
        outcome.sections += Number(found?.sections ?? 0);
        outcome.stamps += Number(found?.stamps ?? 0);
      }
    });
    return outcome;
  }

  /**
   * Sections with a stamp that differs from its target's current hash, in
   * {@link STAMP_ORDER}. A stamp whose target has no current hash is not dirty:
   * a removed target is a broken reference, reported there.
   */
  async listDirtyDocSections(filter: DocDriftPageFilter): Promise<DocReferencePage<DirtyDocSectionRow>> {
    const rows = await this.session.queryAll<CgDocSectionStampsRow & { target_hash: string }>(
      `SELECT ${STAMP_COLUMNS.map((c) => `s.${c}`).join(", ")}, t.target_hash
         FROM cg_doc_section_stamps s JOIN cg_doc_target_hashes t ON t.target_key = s.target_key
        WHERE t.target_hash <> s.stamped_hash
        ORDER BY s.doc_rel_path, s.heading_path, s.section_ordinal, s.target_key`,
    );
    const inScope = docPathScope(filter);
    const sections: DirtyDocSectionRow[] = [];
    let last: { key: string; row: DirtyDocSectionRow } | undefined;
    for (const r of rows) {
      if (!inScope(r.doc_rel_path)) continue;
      const key = `${r.doc_rel_path}\u0000${r.heading_path}\u0000${r.section_ordinal}`;
      if (last?.key !== key) {
        const { docRelPath, headingPath, sectionOrdinal } = fromStampRow(r);
        last = { key, row: { docRelPath, headingPath, sectionOrdinal, changedTargets: [] } };
        sections.push(last.row);
      }
      last.row.changedTargets.push({
        targetKey: r.target_key,
        stampedHash: r.stamped_hash,
        currentHash: r.target_hash,
      });
    }
    return pageOf(sections, filter);
  }

  /** Stored broken references grouped by doc, docs by path; `total` counts docs. */
  async listStoredBrokenDocReferences(filter: DocDriftPageFilter): Promise<DocReferencePage<DocBrokenReferenceGroup>> {
    const rows = await this.session.queryAll<CgDocBrokenRow>(
      `SELECT ${BROKEN_COLUMNS.join(", ")} FROM cg_doc_broken ORDER BY ${BROKEN_ORDER}`,
    );
    const inScope = docPathScope(filter);
    const groups: DocBrokenReferenceGroup[] = [];
    for (const r of rows) {
      if (!inScope(r.doc_rel_path)) continue;
      const tail = groups.at(-1);
      const reference = fromBrokenRow(r);
      if (tail?.docRelPath === r.doc_rel_path) tail.references.push(reference);
      else groups.push({ docRelPath: r.doc_rel_path, references: [reference] });
    }
    return pageOf(groups, filter);
  }

  /** Processed docs with no `cg_doc_edges` row, by path. */
  async listUnlinkedDocs(filter: DocDriftPageFilter): Promise<DocReferencePage<UnlinkedDocRow>> {
    const rows = await this.session.queryAll<{ rel_path: string }>(
      `SELECT f.rel_path FROM cg_doc_files f
        WHERE NOT EXISTS (SELECT 1 FROM cg_doc_edges e WHERE e.doc_rel_path = f.rel_path)
        ORDER BY f.rel_path`,
    );
    const inScope = docPathScope(filter);
    return pageOf(
      rows.filter((r) => inScope(r.rel_path)).map((r) => ({ docRelPath: r.rel_path })),
      filter,
    );
  }

  /**
   * The anti-join insert behind every snapshot write: a hash already stored,
   * or named twice in `snapshots`, keeps its first lines. Runs inside the
   * caller's transaction. Lines ride as JSON text (the session binds
   * primitives only) and are cast to `VARCHAR[]` in SQL.
   */
  private async insertAbsentSnapshots(snapshots: readonly DocTargetSnapshot[]): Promise<void> {
    const firstByHash = new Map<string, readonly string[]>();
    for (const snapshot of snapshots) {
      if (!firstByHash.has(snapshot.hash)) firstByHash.set(snapshot.hash, snapshot.lines);
    }
    const rows = [...firstByHash];
    for (let i = 0; i < rows.length; i += SNAPSHOT_INSERT_CHUNK) {
      const chunk = rows.slice(i, i + SNAPSHOT_INSERT_CHUNK);
      await this.session.run(
        `INSERT INTO cg_doc_target_snapshots (hash, lines)
           SELECT v.hash, CAST(CAST(v.lines AS JSON) AS VARCHAR[])
             FROM (VALUES ${chunk.map(() => "(?, ?)").join(", ")}) AS v(hash, lines)
            WHERE NOT EXISTS (SELECT 1 FROM cg_doc_target_snapshots s WHERE s.hash = v.hash)`,
        chunk.flatMap(([hash, lines]) => [hash, JSON.stringify(lines)]),
      );
    }
  }

  /** The edge and broken rows of the named doc files — the keyless half of a replace. */
  private async deleteRowsOf(relPaths: readonly string[]): Promise<void> {
    for (const relPath of relPaths) {
      await this.session.run("DELETE FROM cg_doc_edges WHERE doc_rel_path = ?", [relPath]);
      await this.session.run("DELETE FROM cg_doc_broken WHERE doc_rel_path = ?", [relPath]);
      await this.session.run("DELETE FROM cg_doc_resolution_keys WHERE doc_rel_path = ?", [relPath]);
      await this.session.run("DELETE FROM cg_doc_section_stamps WHERE doc_rel_path = ?", [relPath]);
    }
  }

  private async edgePage(
    column: "target_symbol_id" | "target_rel_path" | "doc_rel_path",
    values: readonly string[],
    limit: number,
    condition = "",
  ): Promise<DocReferencePage<DocReferenceEdgeRow>> {
    if (values.length === 0) return { rows: [], total: 0 };
    const where = `WHERE ${column} IN (${placeholders(values)}) ${condition}`;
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
