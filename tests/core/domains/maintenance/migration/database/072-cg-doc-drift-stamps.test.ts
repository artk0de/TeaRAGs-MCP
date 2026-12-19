import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";

const MIGRATION = "072-cg-doc-drift-stamps.sql";

describe("072 stores doc section target stamps and target hashes (bd tea-rags-mcp-ltqx3)", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-drift-stamps-mig-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const columnsOf = async (table: string) =>
    (
      await db.queryAll<{ column_name: string; data_type: string }>(
        `SELECT column_name, data_type FROM information_schema.columns WHERE table_name = ? ORDER BY ordinal_position`,
        [table],
      )
    ).map((c) => [c.column_name, c.data_type]);

  const indexesOf = async (table: string) =>
    db.queryAll(`SELECT index_name FROM duckdb_indexes() WHERE table_name = ?`, [table]);

  const constraintsOf = async (table: string) =>
    db.queryAll<{ constraint_type: string }>(
      `SELECT constraint_type FROM duckdb_constraints() WHERE table_name = ? AND constraint_type IN ('PRIMARY KEY', 'UNIQUE')`,
      [table],
    );

  it("is registered right after the resolution-keys migration", () => {
    const names = DATABASE_MIGRATIONS.map((m) => m.filename);
    expect(names.indexOf(MIGRATION)).toBe(names.indexOf("071-cg-doc-resolution-keys.sql") + 1);
  });

  it("creates the stamp table with no key and no index of any kind", async () => {
    await runMigrations(db, DATABASE_MIGRATIONS);

    expect(await columnsOf("cg_doc_section_stamps")).toEqual([
      ["doc_rel_path", "VARCHAR"],
      ["heading_path", "VARCHAR"],
      ["section_ordinal", "INTEGER"],
      ["section_text_hash", "VARCHAR"],
      ["target_key", "VARCHAR"],
      ["stamped_hash", "VARCHAR"],
    ]);
    expect(await indexesOf("cg_doc_section_stamps")).toEqual([]);
    expect(await constraintsOf("cg_doc_section_stamps")).toEqual([]);
  });

  it("creates the target hash table with no key and no index of any kind", async () => {
    await runMigrations(db, DATABASE_MIGRATIONS);

    expect(await columnsOf("cg_doc_target_hashes")).toEqual([
      ["target_key", "VARCHAR"],
      ["target_hash", "VARCHAR"],
    ]);
    expect(await indexesOf("cg_doc_target_hashes")).toEqual([]);
    expect(await constraintsOf("cg_doc_target_hashes")).toEqual([]);
  });

  it("seeds nothing and keeps the stored build meta, so stamps are written without re-extracting edges", async () => {
    const before = DATABASE_MIGRATIONS.slice(
      0,
      DATABASE_MIGRATIONS.findIndex((m) => m.filename === MIGRATION),
    );
    await runMigrations(db, before);
    const meta = { revision: 4, symbolFingerprint: "fp", builtAt: "2026-12-19T00:00:00Z" };
    await db.writeDocReferenceMeta(meta);

    await runMigrations(db, DATABASE_MIGRATIONS);

    expect(await db.readDocReferenceMeta()).toEqual(meta);
    expect(await db.queryAll("SELECT * FROM cg_doc_section_stamps")).toEqual([]);
    expect(await db.queryAll("SELECT * FROM cg_doc_target_hashes")).toEqual([]);
  });
});
