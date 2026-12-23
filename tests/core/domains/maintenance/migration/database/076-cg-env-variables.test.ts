import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";

const MIGRATION = "076-cg-env-variables.sql";

/**
 * bd tea-rags-mcp-rgogz — 076 creates the env variable tables. None carries a
 * key or an index: their rows are replaced per file, and DuckDB vacuums deleted
 * rows only for a table without one (bd tea-rags-mcp-dvzdm).
 */
describe("076 creates the env variable tables", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-env-variables-mig-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const envColumns = async (): Promise<string[]> =>
    (
      await db.queryAll<{ col: string }>(
        "SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable AS col " +
          "FROM information_schema.columns WHERE table_name LIKE 'cg_env_%' ORDER BY table_name, ordinal_position",
      )
    ).map((row) => row.col);

  it("over a database migrated through 075 adds three keyless, unindexed tables", async () => {
    await runMigrations(
      db,
      DATABASE_MIGRATIONS.filter((m) => m.filename < MIGRATION),
    );
    expect(await envColumns()).toEqual([]);

    const outcome = await runMigrations(
      db,
      DATABASE_MIGRATIONS.filter((m) => m.filename <= MIGRATION),
    );

    expect(outcome.applied).toEqual([MIGRATION]);
    expect(await envColumns()).toEqual([
      "cg_env_sample_names.rel_path VARCHAR NO",
      "cg_env_sample_names.name VARCHAR NO",
      "cg_env_variable_read_files.rel_path VARCHAR NO",
      "cg_env_variable_reads.rel_path VARCHAR NO",
      "cg_env_variable_reads.name VARCHAR NO",
      "cg_env_variable_reads.is_alias BOOLEAN NO",
      "cg_env_variable_reads.line INTEGER NO",
      "cg_env_variable_reads.symbol_id VARCHAR YES",
      "cg_env_variable_reads.expression VARCHAR NO",
    ]);
    expect(await db.queryAll("SELECT index_name FROM duckdb_indexes() WHERE table_name LIKE 'cg_env_%'")).toEqual([]);
    expect(
      await db.queryAll(
        "SELECT table_name FROM duckdb_constraints() WHERE table_name LIKE 'cg_env_%' AND constraint_type = 'PRIMARY KEY'",
      ),
    ).toEqual([]);
  });

  it("is applied once on a fresh database", async () => {
    expect((await runMigrations(db, DATABASE_MIGRATIONS)).applied).toContain(MIGRATION);
    expect((await runMigrations(db, DATABASE_MIGRATIONS)).applied).toEqual([]);
  });
});
