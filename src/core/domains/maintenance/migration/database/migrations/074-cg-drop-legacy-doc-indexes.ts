/**
 * Codegraph schema — drop the four `cg_doc_*` secondary indexes the pre-edit
 * 070 created (bd tea-rags-mcp-4o7k9).
 *
 * 070 first shipped with non-unique ART indexes over `cg_doc_edges`
 * (`target_symbol_id`, `target_rel_path`, `doc_rel_path`) and `cg_doc_broken`
 * (`doc_rel_path`). It was then edited in place to drop them, because per-file
 * DELETE + INSERT churn drifts a non-unique ART index (bd tea-rags-mcp-m7png).
 * The ledger records 070 by filename, so a database migrated before the edit
 * never re-ran it and still carries all four. A full doc-reference rebuild
 * deletes every edge, the drifted index answers "Failed to delete all rows from
 * index", and the autocheckpoint invalidates the database. Readers do not need
 * the indexes: lookups fall back to a scan. A fresh database never had them,
 * so this is a no-op there.
 *
 * Companion `.sql` mirrors this for the disk-loading test path. Keep in sync.
 */
export const SQL_074_CG_DROP_LEGACY_DOC_INDEXES = `
DROP INDEX IF EXISTS idx_cg_doc_edges_target_symbol;
DROP INDEX IF EXISTS idx_cg_doc_edges_target_rel_path;
DROP INDEX IF EXISTS idx_cg_doc_edges_doc_rel_path;
DROP INDEX IF EXISTS idx_cg_doc_broken_doc_rel_path;
`;
