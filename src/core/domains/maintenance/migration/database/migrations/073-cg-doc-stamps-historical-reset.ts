/**
 * Codegraph data — clear doc section stamps for the historical baseline (bd
 * tea-rags-mcp-ltqx3, spec decision 5).
 *
 * 072's first build stamped every section from the current code, so drift
 * that predated the feature showed clean. A section's first stamp now comes
 * from git history; dropping every stored stamp makes every section new
 * again, and `DOC_REFERENCE_REVISION` 7 re-extracts every doc so each one is
 * re-stamped through history on the next completion. Target hashes stay: they
 * are the current code, not a judgement about it.
 *
 * Companion `.sql` mirrors this for the disk-loading test path. Keep in sync.
 */
export const SQL_073_CG_DOC_STAMPS_HISTORICAL_RESET = `
DELETE FROM cg_doc_section_stamps;
`;
