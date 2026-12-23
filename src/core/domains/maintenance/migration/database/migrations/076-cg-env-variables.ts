/**
 * Codegraph schema — env variable reads and the names env sample files declare
 * (bd tea-rags-mcp-rgogz).
 *
 * - `cg_env_variable_reads` — one row per read site and key, from the file's
 *   `FileExtraction.envVariableReads` facts. `symbol_id` is NULL at file scope.
 * - `cg_env_variable_read_files` — the files whose reads were collected, one row
 *   each, a file reading nothing included. An applied migration leaves existing
 *   graphs with no reads at all, which looks exactly like a project that reads
 *   none; a file tracked in `cg_symbols_files` and missing here is one walked
 *   before the reads were collected.
 * - `cg_env_sample_names` — each name an env sample file (`.env.example`)
 *   declares.
 *
 * No primary key and no secondary index, as in 033 and 049: the rows are
 * replaced per file, and DuckDB vacuums deleted rows at checkpoint only for a
 * table WITHOUT an index (bd tea-rags-mcp-dvzdm).
 *
 * Companion `.sql` mirrors this for the disk-loading test path. Keep in sync.
 */
export const SQL_076_CG_ENV_VARIABLES = `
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
`;
