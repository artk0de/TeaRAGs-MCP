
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
