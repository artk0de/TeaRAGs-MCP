/**
 * Codegraph schema — per-doc resolution keys (bd tea-rags-mcp-2ni6t).
 *
 * `cg_doc_resolution_keys` holds, per processed doc file, every resolution key
 * its extraction read (a symbol-table or file-set lookup) with the digest of
 * the answer it saw. On a moved symbol fingerprint the `DocReferenceBuilder`
 * re-evaluates each stored key against the current graph and re-extracts only
 * the docs one of whose keys answers differently, instead of every doc.
 * Replaced per doc file with the doc's `cg_doc_edges` / `cg_doc_broken` rows,
 * so a doc's keys always describe the answers its stored rows were resolved
 * from.
 *
 * No key and no secondary index (bd tea-rags-mcp-m7png, the same per-file
 * delete+insert churn as `cg_doc_edges`).
 *
 * Backfill: an existing database holds docs built before any key was stored,
 * and an empty key set would read as "depends on nothing". The `cg_doc_meta`
 * row is therefore dropped, so the first completion after the upgrade is a
 * full rebuild that seeds every doc's keys.
 *
 * Companion `.sql` mirrors this for the disk-loading test path. Keep in sync.
 */
export const SQL_071_CG_DOC_RESOLUTION_KEYS = `
CREATE TABLE IF NOT EXISTS cg_doc_resolution_keys (
  doc_rel_path   VARCHAR NOT NULL,
  resolution_key VARCHAR NOT NULL,
  answer_digest  VARCHAR NOT NULL
);

DELETE FROM cg_doc_meta;
`;
