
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
