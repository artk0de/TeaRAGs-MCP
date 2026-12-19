import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";

const MIGRATION = "074-cg-drop-legacy-doc-indexes.sql";

/** The secondary indexes 070 created before it was edited (7dd812a32 → 8abdcfdff). */
const LEGACY_070_INDEX_DDL = [
  "CREATE INDEX IF NOT EXISTS idx_cg_doc_edges_target_symbol ON cg_doc_edges (target_symbol_id)",
  "CREATE INDEX IF NOT EXISTS idx_cg_doc_edges_target_rel_path ON cg_doc_edges (target_rel_path)",
  "CREATE INDEX IF NOT EXISTS idx_cg_doc_edges_doc_rel_path ON cg_doc_edges (doc_rel_path)",
  "CREATE INDEX IF NOT EXISTS idx_cg_doc_broken_doc_rel_path ON cg_doc_broken (doc_rel_path)",
];

/**
 * bd tea-rags-mcp-4o7k9 — a database migrated by the pre-edit 070 still carries
 * four non-unique ART indexes over the `cg_doc_*` tables. A full doc-reference
 * rebuild deletes every edge, and a drifted index answers "Failed to delete all
 * rows from index", which invalidates the database. 074 drops them.
 */
describe("074 drops the legacy doc-reference indexes the pre-edit 070 created", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-legacy-index-mig-"));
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

  it("is registered right after the historical stamp reset", () => {
    const names = DATABASE_MIGRATIONS.map((m) => m.filename);
    expect(names.indexOf(MIGRATION)).toBe(names.indexOf("073-cg-doc-stamps-historical-reset.sql") + 1);
  });

  it("drops all four legacy indexes, and a delete of every edge succeeds", async () => {
    await runMigrations(
      db,
      DATABASE_MIGRATIONS.filter((m) => m.filename < MIGRATION),
    );
    for (const ddl of LEGACY_070_INDEX_DDL) await db.exec(ddl);
    await db.exec(
      "INSERT INTO cg_doc_edges (doc_rel_path, section_start, section_end, heading_path, kind, mention, " +
        "target_symbol_id, target_rel_path, resolution) VALUES " +
        "('docs/a.md', 1, 9, 'A', 'symbol', 'Foo', 'Foo', 'src/foo.ts', 'exact'), " +
        "('docs/b.md', 1, 9, 'B', 'path', 'src/bar.ts', NULL, 'src/bar.ts', 'exact')",
    );
    await db.exec(
      "INSERT INTO cg_doc_broken (doc_rel_path, section_start, section_end, heading_path, kind, mention) " +
        "VALUES ('docs/a.md', 1, 9, 'A', 'symbol', 'Gone')",
    );
    await db.exec("CHECKPOINT");
    expect(await docIndexes()).toHaveLength(4);

    const outcome = await runMigrations(db, DATABASE_MIGRATIONS);

    expect(outcome.applied).toContain(MIGRATION);
    expect(await docIndexes()).toEqual([]);
    await db.exec("DELETE FROM cg_doc_edges");
    await db.exec("DELETE FROM cg_doc_broken");
    expect(await db.queryAll("SELECT * FROM cg_doc_edges")).toEqual([]);
    expect(await db.queryAll("SELECT * FROM cg_doc_broken")).toEqual([]);
  });

  it("is a no-op on a fresh database, which never had the indexes", async () => {
    const outcome = await runMigrations(db, DATABASE_MIGRATIONS);

    expect(outcome.applied).toContain(MIGRATION);
    expect(await docIndexes()).toEqual([]);
    expect((await runMigrations(db, DATABASE_MIGRATIONS)).applied).toEqual([]);
  });
});
