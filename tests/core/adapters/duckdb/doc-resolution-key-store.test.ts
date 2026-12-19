/**
 * The doc reference store's resolution-key rows (bd tea-rags-mcp-2ni6t): a doc
 * write replaces its key rows with its edges, a deleted doc takes them along,
 * and the read returns every stored (doc, key, digest).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../src/core/adapters/duckdb/client.js";
import type { DocReferenceFileWrite } from "../../../../src/core/contracts/types/codegraph.js";
import { DATABASE_MIGRATIONS } from "../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../src/core/domains/maintenance/migration/database/runner.js";

const write = (relPath: string, keys: [string, string][]): DocReferenceFileWrite => ({
  file: { relPath, contentHash: `${relPath}#h` },
  edges: [],
  broken: [],
  resolutionKeys: keys.map(([resolutionKey, answerDigest]) => ({ resolutionKey, answerDigest })),
});

describe("DuckDbGraphClient — doc resolution keys (bd tea-rags-mcp-2ni6t)", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-resolution-keys-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("replaces a doc's key rows on re-write and drops them with the doc", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", [
        ["short\u0000perform", "d1"],
        ["file\u0000src/x.ts", "d2"],
      ]),
      write("docs/b.md", [["short\u0000perform", "d1"]]),
    ]);
    await db.replaceDocReferenceFiles([write("docs/a.md", [["short\u0000run", "d3"]])]);

    const sorted = async () =>
      (await db.storedDocResolutionKeys()).sort(
        (x, y) => x.docRelPath.localeCompare(y.docRelPath) || x.resolutionKey.localeCompare(y.resolutionKey),
      );
    expect(await sorted()).toEqual([
      { docRelPath: "docs/a.md", resolutionKey: "short\u0000run", answerDigest: "d3" },
      { docRelPath: "docs/b.md", resolutionKey: "short\u0000perform", answerDigest: "d1" },
    ]);

    await db.deleteDocReferenceFiles(["docs/b.md"]);
    expect(await sorted()).toEqual([{ docRelPath: "docs/a.md", resolutionKey: "short\u0000run", answerDigest: "d3" }]);
  });

  it("a write without keys stores none", async () => {
    await db.replaceDocReferenceFiles([{ file: { relPath: "docs/c.md", contentHash: "h" }, edges: [], broken: [] }]);

    expect(await db.storedDocResolutionKeys()).toEqual([]);
  });
});
