/**
 * Codegraph schema — doc references (bd tea-rags-mcp-kv08a).
 *
 * Markdown doc sections → the code they reference, built by the
 * `DocReferenceBuilder` collection-completion hook and replaced per doc file
 * (design: docs/superpowers/specs/2026-12-19-doc-references-design.md).
 *
 * - `cg_doc_files`: every doc file the hook processed, with the content hash
 *   it was extracted from — the incremental diff's stored side.
 * - `cg_doc_edges`: one accepted reference per row. `target_symbol_id` is NULL
 *   for a link to a file or directory; `heading_path` is the section's heading
 *   chain as a JSON array (the `cg_symbols.scope_json` convention).
 * - `cg_doc_broken`: code-looking mentions that resolve to nothing.
 * - `cg_doc_meta`: the singleton build row (`id = 1`) — extractor revision and
 *   the fingerprint over code file hashes; either one moving rebuilds every doc.
 *
 * The `cg_doc_` prefix is deliberate: a `cg_temporal_` name would join the
 * co-change revision guard's table set.
 *
 * Additive: no `codegraphSchema` bump. A database that predates it has an empty
 * `cg_doc_files`, so the first completion after the upgrade builds everything.
 *
 * Companion `.sql` mirrors this for the disk-loading test path. Keep in sync.
 */
export const SQL_070_CG_DOC_REFERENCES = `
CREATE TABLE IF NOT EXISTS cg_doc_files (
  rel_path     VARCHAR PRIMARY KEY,
  content_hash VARCHAR NOT NULL
);

CREATE TABLE IF NOT EXISTS cg_doc_edges (
  doc_rel_path     VARCHAR NOT NULL,
  section_start    INTEGER NOT NULL,
  section_end      INTEGER NOT NULL,
  heading_path     VARCHAR NOT NULL,
  kind             VARCHAR NOT NULL,
  mention          VARCHAR NOT NULL,
  target_symbol_id VARCHAR,
  target_rel_path  VARCHAR NOT NULL,
  resolution       VARCHAR NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cg_doc_edges_target_symbol ON cg_doc_edges (target_symbol_id);
CREATE INDEX IF NOT EXISTS idx_cg_doc_edges_target_rel_path ON cg_doc_edges (target_rel_path);
CREATE INDEX IF NOT EXISTS idx_cg_doc_edges_doc_rel_path ON cg_doc_edges (doc_rel_path);

CREATE TABLE IF NOT EXISTS cg_doc_broken (
  doc_rel_path  VARCHAR NOT NULL,
  section_start INTEGER NOT NULL,
  section_end   INTEGER NOT NULL,
  heading_path  VARCHAR NOT NULL,
  kind          VARCHAR NOT NULL,
  mention       VARCHAR NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cg_doc_broken_doc_rel_path ON cg_doc_broken (doc_rel_path);

CREATE TABLE IF NOT EXISTS cg_doc_meta (
  id                 INTEGER PRIMARY KEY,
  revision           INTEGER NOT NULL,
  symbol_fingerprint VARCHAR NOT NULL,
  built_at           VARCHAR NOT NULL
);
`;
