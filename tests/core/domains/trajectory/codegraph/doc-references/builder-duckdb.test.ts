/**
 * `DocReferenceBuilder` over a real migrated DuckDB graph (bd
 * tea-rags-mcp-kv08a): the symbols it resolves against come from `cg_symbols`,
 * its rows land in the `cg_doc_*` tables, and the second completion over an
 * unchanged tree is a no-op.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { MarkdownDocSectionSplitter } from "../../../../../../src/core/api/internal/ops/markdown-doc-section-splitter.js";
import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { DocReferenceBuilder } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const CHARGE: SymbolDefinition = {
  relPath: "app/billing/charge.rb",
  symbolId: "Billing::Charge#perform",
  fqName: "Billing::Charge#perform",
  shortName: "perform",
  scope: ["Billing", "Charge"],
  startLine: 5,
  endLine: 9,
};
/** The container a stale `Billing::Charge#…` member mention is judged against (kv08a T7, D5). */
const CHARGE_CLASS: SymbolDefinition = {
  relPath: "app/billing/charge.rb",
  symbolId: "Billing::Charge",
  fqName: "Billing::Charge",
  shortName: "Charge",
  scope: ["Billing"],
  startLine: 1,
  endLine: 20,
};

const DOCS: Record<string, string> = {
  "docs/guide.md": [
    "# Guide",
    "",
    "## Billing",
    "",
    "Calls `Billing::Charge#perform`; see [the charge](../app/billing/charge.rb).",
    "A stale pointer: `Billing::Charge#refund`.",
  ].join("\n"),
};

describe("DocReferenceBuilder over DuckDB (bd tea-rags-mcp-kv08a)", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-builder-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    await db.upsertSymbolsBulk([{ relPath: CHARGE.relPath, definitions: [CHARGE_CLASS, CHARGE] }]);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("stores the doc's edges and broken references, then skips an unchanged tree", async () => {
    const builder = new DocReferenceBuilder({
      splitter: new MarkdownDocSectionSplitter({ maxChunkSize: 2500 }),
      readProjectFile: (_root, relPath) => DOCS[relPath],
    });
    const fileContentHashes = new Map([
      ["docs/guide.md", "g1"],
      ["app/billing/charge.rb", "c1"],
    ]);
    const context = { projectRoot: "/repo", graphDb: db, fileContentHashes, runCoversCorpus: true };

    const first = await builder.onCollectionComplete(context);
    expect(first).toMatchObject({ status: "built", fullRebuild: true, docsRebuilt: 1 });

    const bySymbol = await db.docReferencesToSymbols(["Billing::Charge#perform"], 5);
    expect(bySymbol.rows.map((row) => [row.docRelPath, row.headingPath, row.resolution])).toEqual([
      ["docs/guide.md", ["Guide", "Billing"], "exact"],
    ]);
    const byFile = await db.docReferencesToFiles(["app/billing/charge.rb"], 5);
    expect(byFile.total).toBeGreaterThanOrEqual(1);
    const broken = await db.docBrokenReferences({ limit: 5 });
    expect(broken.rows.map((row) => row.mention)).toEqual(["Billing::Charge#refund"]);
    expect(await db.storedDocReferenceFiles()).toEqual([{ relPath: "docs/guide.md", contentHash: "g1" }]);

    expect((await builder.onCollectionComplete(context)).status).toBe("fresh");
  });
});
