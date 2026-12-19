
CREATE TABLE IF NOT EXISTS cg_doc_resolution_keys (
  doc_rel_path   VARCHAR NOT NULL,
  resolution_key VARCHAR NOT NULL,
  answer_digest  VARCHAR NOT NULL
);

DELETE FROM cg_doc_meta;
