/**
 * Codegraph schema — doc drift stamps (bd tea-rags-mcp-ltqx3).
 *
 * `cg_doc_section_stamps` holds, per doc section `(doc_rel_path, heading_path,
 * section_ordinal)`, the hash of every code target the section cites as it was
 * when the section was last written or acknowledged, together with the hash of
 * the section's own text. Replaced per doc file with the doc's `cg_doc_edges`
 * rows and dropped with the doc, like `cg_doc_resolution_keys`.
 *
 * `cg_doc_target_hashes` holds the current hash of every drift target (a
 * symbol body or a code file). A section is dirty when one of its stamps
 * differs from its target's current hash.
 *
 * No key and no secondary index (bd tea-rags-mcp-m7png, the same per-file
 * delete+insert churn as `cg_doc_edges`).
 *
 * Seeds nothing and keeps `cg_doc_meta`: the first completion after the
 * upgrade stamps every section from the current code, so existing docs start
 * clean, and stamps are written without re-extracting edges.
 *
 * Companion `.sql` mirrors this for the disk-loading test path. Keep in sync.
 */
export const SQL_072_CG_DOC_DRIFT_STAMPS = `
CREATE TABLE IF NOT EXISTS cg_doc_section_stamps (
  doc_rel_path      VARCHAR NOT NULL,
  heading_path      VARCHAR NOT NULL,
  section_ordinal   INTEGER NOT NULL,
  section_text_hash VARCHAR NOT NULL,
  target_key        VARCHAR NOT NULL,
  stamped_hash      VARCHAR NOT NULL
);

CREATE TABLE IF NOT EXISTS cg_doc_target_hashes (
  target_key  VARCHAR NOT NULL,
  target_hash VARCHAR NOT NULL
);
`;
