import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";

const MIGRATION = "071-cg-doc-resolution-keys.sql";

describe("071 stores per-doc resolution keys (bd tea-rags-mcp-2ni6t)", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-resolution-keys-mig-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is registered right after the doc-references migration", () => {
    const names = DATABASE_MIGRATIONS.map((m) => m.filename);
    expect(names.indexOf(MIGRATION)).toBe(names.indexOf("070-cg-doc-references.sql") + 1);
  });

  it("creates the key table with no index of any kind", async () => {
    await runMigrations(db, DATABASE_MIGRATIONS);

    const columns = await db.queryAll<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = ? ORDER BY ordinal_position`,
      ["cg_doc_resolution_keys"],
    );
    expect(columns.map((c) => c.column_name)).toEqual(["doc_rel_path", "resolution_key", "answer_digest"]);
    const indexes = await db.queryAll<{ expressions: string }>(
      `SELECT expressions FROM duckdb_indexes() WHERE table_name = ?`,
      ["cg_doc_resolution_keys"],
    );
    expect(indexes).toEqual([]);
  });

  it("drops the stored build meta, so the first completion after it rebuilds every doc and seeds the keys", async () => {
    const before = DATABASE_MIGRATIONS.slice(
      0,
      DATABASE_MIGRATIONS.findIndex((m) => m.filename === MIGRATION),
    );
    await runMigrations(db, before);
    await db.writeDocReferenceMeta({ revision: 4, symbolFingerprint: "fp", builtAt: "2026-12-19T00:00:00Z" });

    await runMigrations(db, DATABASE_MIGRATIONS);

    expect(await db.readDocReferenceMeta()).toBeUndefined();
  });
});
