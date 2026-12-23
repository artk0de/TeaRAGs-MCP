
CREATE TABLE IF NOT EXISTS cg_env_variable_reads (
  rel_path   VARCHAR NOT NULL,
  name       VARCHAR NOT NULL,
  is_alias   BOOLEAN NOT NULL,
  line       INTEGER NOT NULL,
  symbol_id  VARCHAR,
  expression VARCHAR NOT NULL
);
CREATE TABLE IF NOT EXISTS cg_env_variable_read_files (
  rel_path VARCHAR NOT NULL
);
CREATE TABLE IF NOT EXISTS cg_env_sample_names (
  rel_path VARCHAR NOT NULL,
  name     VARCHAR NOT NULL
);
