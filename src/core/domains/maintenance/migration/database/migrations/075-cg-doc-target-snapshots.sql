
CREATE TABLE IF NOT EXISTS cg_doc_target_snapshots (
  hash  VARCHAR PRIMARY KEY,
  lines VARCHAR[] NOT NULL
);
