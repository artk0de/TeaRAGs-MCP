/**
 * Codegraph schema — `cg_doc_target_snapshots`, the content-addressed lines
 * behind a directory or surface target hash (bd tea-rags-mcp-bwilt.2).
 *
 * A row is written once per hash and never updated: the builder and an
 * acknowledgement insert it by an anti-join, so a hash both write never
 * conflicts. `review_docs` diffs a stamped snapshot against the current one,
 * and the doc-target GC deletes a snapshot no stamp or target hash cites. The
 * primary key is the one index: unique and never updated, like
 * `cg_doc_files.rel_path`, unlike the churned non-unique indexes 074 dropped.
 *
 * Companion `.sql` mirrors this for the disk-loading test path. Keep in sync.
 */
export const SQL_075_CG_DOC_TARGET_SNAPSHOTS = `
CREATE TABLE IF NOT EXISTS cg_doc_target_snapshots (
  hash  VARCHAR PRIMARY KEY,
  lines VARCHAR[] NOT NULL
);
`;
