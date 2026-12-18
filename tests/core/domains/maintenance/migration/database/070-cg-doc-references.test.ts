import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";

const MIGRATION = "070-cg-doc-references.sql";

describe("070 stores doc references (bd tea-rags-mcp-kv08a)", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  const columnsOf = async (table: string): Promise<string[]> =>
    (
      await db.queryAll<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = ? ORDER BY ordinal_position`,
        [table],
      )
    ).map((c) => c.column_name);

  const indexedColumnsOf = async (table: string): Promise<string[]> =>
    (
      await db.queryAll<{ expressions: string }>(
        `SELECT expressions FROM duckdb_indexes() WHERE table_name = ? ORDER BY expressions`,
        [table],
      )
    ).map((i) => i.expressions);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-references-mig-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is registered right after the storage-format-2 migration", () => {
    const names = DATABASE_MIGRATIONS.map((m) => m.filename);
    expect(names.indexOf(MIGRATION)).toBe(names.indexOf("069-cg-storage-format-2.ts") + 1);
  });

  it("creates the doc file, edge, broken and meta tables", async () => {
    await runMigrations(db, DATABASE_MIGRATIONS);

    expect(await columnsOf("cg_doc_files")).toEqual(["rel_path", "content_hash"]);
    expect(await columnsOf("cg_doc_edges")).toEqual([
      "doc_rel_path",
      "section_start",
      "section_end",
      "heading_path",
      "kind",
      "mention",
      "target_symbol_id",
      "target_rel_path",
      "resolution",
    ]);
    expect(await columnsOf("cg_doc_broken")).toEqual([
      "doc_rel_path",
      "section_start",
      "section_end",
      "heading_path",
      "kind",
      "mention",
    ]);
    expect(await columnsOf("cg_doc_meta")).toEqual(["id", "revision", "symbol_fingerprint", "built_at"]);
  });

  // bd tea-rags-mcp-m7png: per-file delete+insert churn drifted a non-unique ART
  // index on taxdome's file-edge table. These tables hold thousands of rows, so
  // a scan is cheap and no secondary index is created on them.
  it("creates no secondary index on the edge and broken tables", async () => {
    await runMigrations(db, DATABASE_MIGRATIONS);

    expect(await indexedColumnsOf("cg_doc_edges")).toEqual([]);
    expect(await indexedColumnsOf("cg_doc_broken")).toEqual([]);
  });

  it("is idempotent", async () => {
    await runMigrations(db, DATABASE_MIGRATIONS);

    const outcome = await runMigrations(db, DATABASE_MIGRATIONS);

    expect(outcome.applied).not.toContain(MIGRATION);
  });
});
