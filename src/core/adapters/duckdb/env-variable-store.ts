/**
 * Persistence for the env variable tables (migration 076, bd
 * tea-rags-mcp-rgogz): which file reads which env variable, which files had
 * their reads collected, and which names env sample files declare.
 *
 * Reads are written like `cg_symbols_edges_field`: the FILE is the unit of
 * change and a re-walked file whose rows did not move is left untouched. The
 * sample names are one small list, replaced as a whole when it moved.
 */

import type {
  CodegraphEnvVariableStore,
  EnvSampleNameRow,
  EnvVariableReadCoverage,
  EnvVariableReadFact,
  EnvVariableReadReplaceEntry,
  RelPath,
  StoredEnvVariableRead,
} from "../../contracts/types/codegraph.js";
import { fileScopedRowFingerprint, replaceFileScopedRows, type FileScopedRowTable } from "./file-scoped-row-replace.js";
import type { DuckDbGraphSession } from "./graph-session.js";

const CG_ENV_VARIABLE_READS_TABLE: FileScopedRowTable<EnvVariableReadFact> = {
  table: "cg_env_variable_reads",
  fileColumn: "rel_path",
  columns: ["rel_path", "name", "is_alias", "line", "symbol_id", "expression"],
  cells: (relPath, row) => [relPath, row.name, row.isAlias, row.line, row.symbolId ?? null, row.expression],
};

/** One row per collected file: the row IS the path, so an entry carries it as its only row. */
const CG_ENV_VARIABLE_READ_FILES_TABLE: FileScopedRowTable<RelPath> = {
  table: "cg_env_variable_read_files",
  fileColumn: "rel_path",
  columns: ["rel_path"],
  cells: (relPath) => [relPath],
};

interface EnvVariableReadDbRow {
  rel_path: string;
  name: string;
  is_alias: boolean;
  line: number;
  symbol_id: string | null;
  expression: string;
}

function toStoredEnvVariableRead(row: EnvVariableReadDbRow): StoredEnvVariableRead {
  return {
    relPath: row.rel_path,
    name: row.name,
    isAlias: row.is_alias,
    line: Number(row.line),
    ...(row.symbol_id === null ? {} : { symbolId: row.symbol_id }),
    expression: row.expression,
  };
}

export class DuckDbEnvVariableStore implements CodegraphEnvVariableStore {
  constructor(private readonly session: DuckDbGraphSession) {}

  /**
   * The reads land before the coverage mark, each in its own transaction: a
   * crash between them leaves a file uncovered with fresh rows, never covered
   * with stale ones.
   */
  async replaceEnvVariableReadsBulk(entries: readonly EnvVariableReadReplaceEntry[]): Promise<void> {
    await replaceFileScopedRows(this.session, CG_ENV_VARIABLE_READS_TABLE, entries);
    await replaceFileScopedRows(
      this.session,
      CG_ENV_VARIABLE_READ_FILES_TABLE,
      entries.map(({ relPath }) => ({ relPath, rows: [relPath] })),
    );
  }

  async listEnvVariableReads(): Promise<StoredEnvVariableRead[]> {
    const rows = await this.session.queryAll<EnvVariableReadDbRow>(
      `SELECT ${CG_ENV_VARIABLE_READS_TABLE.columns.join(", ")} FROM cg_env_variable_reads
        ORDER BY name, rel_path, line, is_alias, expression, symbol_id NULLS FIRST`,
    );
    return rows.map(toStoredEnvVariableRead);
  }

  async getEnvVariableReadCoverage(): Promise<EnvVariableReadCoverage> {
    const [row] = await this.session.queryAll<{ tracked: number | bigint; covered: number | bigint }>(
      `SELECT COUNT(*) AS tracked,
              COUNT(*) FILTER (WHERE rel_path IN (SELECT rel_path FROM cg_env_variable_read_files)) AS covered
         FROM cg_symbols_files`,
    );
    return { trackedFiles: Number(row.tracked), coveredFiles: Number(row.covered) };
  }

  async replaceEnvSampleNames(rows: readonly EnvSampleNameRow[]): Promise<void> {
    const incoming = new Map(
      rows.map(({ relPath, name }) => [fileScopedRowFingerprint([relPath, name]), [relPath, name]]),
    );
    return this.session.transaction(async () => {
      const stored = await this.listEnvSampleNames();
      const unchanged =
        stored.length === incoming.size &&
        stored.every(({ relPath, name }) => incoming.has(fileScopedRowFingerprint([relPath, name])));
      if (unchanged) return;
      await this.session.recreateEmptyTable("cg_env_sample_names");
      await this.session.insertBatched("cg_env_sample_names", ["rel_path", "name"], [...incoming.values()]);
    });
  }

  async listEnvSampleNames(): Promise<EnvSampleNameRow[]> {
    const rows = await this.session.queryAll<{ rel_path: string; name: string }>(
      "SELECT rel_path, name FROM cg_env_sample_names ORDER BY name, rel_path",
    );
    return rows.map((row) => ({ relPath: row.rel_path, name: row.name }));
  }
}
