import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";

const MIGRATION = "075-cg-doc-target-snapshots.sql";

/**
 * bd tea-rags-mcp-bwilt.2 (spec §3) — 075 creates the content-addressed
 * snapshot table behind directory and surface hashes. Its primary key is the
 * one index it may carry: unique and never updated, unlike the churned
 * non-unique indexes 074 dropped.
 */
describe("075 creates cg_doc_target_snapshots", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-target-snapshots-mig-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const docIndexes = async (): Promise<string[]> =>
    (
      await db.queryAll<{ index_name: string }>(
        "SELECT index_name FROM duckdb_indexes() WHERE table_name LIKE 'cg_doc_%' ORDER BY 1",
      )
    ).map((row) => row.index_name);

  const columns = async (): Promise<{ column_name: string; data_type: string }[]> =>
    db.queryAll<{ column_name: string; data_type: string }>(
      "SELECT column_name, data_type FROM information_schema.columns " +
        "WHERE table_name = 'cg_doc_target_snapshots' ORDER BY ordinal_position",
    );

  it("is registered right after the legacy doc index drop", () => {
    const names = DATABASE_MIGRATIONS.map((m) => m.filename);
    expect(names.indexOf(MIGRATION)).toBe(names.indexOf("074-cg-drop-legacy-doc-indexes.sql") + 1);
  });

  it("over a database migrated through 074 adds the table with a hash key and a list of lines, and no index", async () => {
    await runMigrations(
      db,
      DATABASE_MIGRATIONS.filter((m) => m.filename < MIGRATION),
    );
    expect(await columns()).toEqual([]);

    const outcome = await runMigrations(db, DATABASE_MIGRATIONS);

    expect(outcome.applied).toEqual([MIGRATION, "076-cg-env-variables.sql"]);
    expect(await columns()).toEqual([
      { column_name: "hash", data_type: "VARCHAR" },
      { column_name: "lines", data_type: "VARCHAR[]" },
    ]);
    expect(await docIndexes()).toEqual([]);
    await db.exec("INSERT INTO cg_doc_target_snapshots VALUES ('h1', ['a', 'b'])");
    await expect(db.exec("INSERT INTO cg_doc_target_snapshots VALUES ('h1', ['c'])")).rejects.toThrow();
  });

  it("is applied once on a fresh database", async () => {
    const outcome = await runMigrations(db, DATABASE_MIGRATIONS);

    expect(outcome.applied).toContain(MIGRATION);
    expect((await runMigrations(db, DATABASE_MIGRATIONS)).applied).toEqual([]);
  });
});
