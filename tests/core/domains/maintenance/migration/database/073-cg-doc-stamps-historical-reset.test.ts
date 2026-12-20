import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { DOC_REFERENCE_REVISION } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const MIGRATION = "073-cg-doc-stamps-historical-reset.sql";

describe("073 clears doc section stamps so every section re-stamps through history (bd tea-rags-mcp-ltqx3)", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-stamps-reset-mig-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is registered right after the drift-stamps migration", () => {
    const names = DATABASE_MIGRATIONS.map((m) => m.filename);
    expect(names.indexOf(MIGRATION)).toBe(names.indexOf("072-cg-doc-drift-stamps.sql") + 1);
  });

  it("drops every stamp and keeps the target hashes", async () => {
    const before = DATABASE_MIGRATIONS.slice(
      0,
      DATABASE_MIGRATIONS.findIndex((m) => m.filename === MIGRATION),
    );
    await runMigrations(db, before);
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: "docs/a.md", contentHash: "a" },
        edges: [],
        broken: [],
        sectionStamps: [
          {
            docRelPath: "docs/a.md",
            headingPath: ["A"],
            sectionOrdinal: 0,
            sectionTextHash: "t",
            targetKey: "k",
            stampedHash: "h",
          },
        ],
      },
    ]);
    await db.replaceDocTargetHashes([{ targetKey: "k", targetHash: "h" }], []);

    await runMigrations(db, DATABASE_MIGRATIONS);

    expect(await db.queryAll("SELECT * FROM cg_doc_section_stamps")).toEqual([]);
    expect(await db.listDocTargetHashes()).toEqual([{ targetKey: "k", targetHash: "h" }]);
  });

  it("ships with doc-reference revision 8, so every doc re-extracts and re-stamps", () => {
    expect(DOC_REFERENCE_REVISION).toBe(12);
  });
});
