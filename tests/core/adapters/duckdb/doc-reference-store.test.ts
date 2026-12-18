/**
 * The doc reference store (bd tea-rags-mcp-kv08a): per-doc-file replace, the
 * stored-file universe the completion hook diffs content hashes against, the
 * build meta row, and the paged reads the review surfaces consume.
 *
 * Invariants under test:
 *   - `replaceDocReferenceFiles` replaces ONLY the doc files named, and a
 *     re-written file loses its old edges and broken rows (replace, not union);
 *   - a re-written file keeps ONE `cg_doc_files` row with the new hash — the
 *     primary key is updated in place, never deleted and re-inserted in one
 *     transaction (the native-abort shape `applyScopedRowDiff` documents);
 *   - the reads are paged: `rows` capped by `limit` in a stable order
 *     (doc_rel_path, section_start), `total` counting every match;
 *   - `docBrokenReferences` narrows to the named doc files when given;
 *   - the meta row is a singleton that a second write replaces.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../src/core/adapters/duckdb/client.js";
import type {
  DocBrokenReferenceRow,
  DocReferenceEdgeRow,
  DocReferenceFileWrite,
} from "../../../../src/core/contracts/types/codegraph.js";
import { DATABASE_MIGRATIONS } from "../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../src/core/domains/maintenance/migration/database/runner.js";

function edge(docRelPath: string, sectionStart: number, over: Partial<DocReferenceEdgeRow> = {}): DocReferenceEdgeRow {
  return {
    docRelPath,
    sectionStart,
    sectionEnd: sectionStart + 9,
    headingPath: ["Guide", `Section ${sectionStart}`],
    kind: "symbol",
    mention: "Foo#bar",
    targetSymbolId: "Foo#bar",
    targetRelPath: "src/foo.ts",
    resolution: "exact",
    ...over,
  };
}

function broken(docRelPath: string, sectionStart: number, mention: string): DocBrokenReferenceRow {
  return {
    docRelPath,
    sectionStart,
    sectionEnd: sectionStart + 4,
    headingPath: ["Guide"],
    kind: "link",
    mention,
  };
}

function write(
  relPath: string,
  contentHash: string,
  edges: DocReferenceEdgeRow[],
  brokenRows: DocBrokenReferenceRow[] = [],
): DocReferenceFileWrite {
  return { file: { relPath, contentHash }, edges, broken: brokenRows };
}

describe("DuckDbGraphClient — doc reference store (bd tea-rags-mcp-kv08a)", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-references-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("replaces only the named doc files and a re-write loses its stale rows", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", "h1", [edge("docs/a.md", 1), edge("docs/a.md", 20)], [broken("docs/a.md", 1, "src/gone.ts")]),
      write("docs/b.md", "h2", [edge("docs/b.md", 3)]),
    ]);

    await db.replaceDocReferenceFiles([write("docs/a.md", "h1b", [edge("docs/a.md", 5)])]);

    expect(await db.storedDocReferenceFiles()).toEqual([
      { relPath: "docs/a.md", contentHash: "h1b" },
      { relPath: "docs/b.md", contentHash: "h2" },
    ]);
    const page = await db.docReferencesToSymbols(["Foo#bar"], 10);
    expect(page.rows.map((r) => [r.docRelPath, r.sectionStart])).toEqual([
      ["docs/a.md", 5],
      ["docs/b.md", 3],
    ]);
    expect((await db.docBrokenReferences({ limit: 10 })).total).toBe(0);
  });

  it("round-trips every edge field, a null symbol target and the heading path included", async () => {
    const fileLink = edge("docs/a.md", 7, {
      kind: "link",
      mention: "../src/foo.ts",
      targetSymbolId: null,
      targetRelPath: "src/foo.ts",
      resolution: "unique-name",
      headingPath: ["Top", "Mid", "Leaf"],
    });
    await db.replaceDocReferenceFiles([write("docs/a.md", "h", [fileLink])]);

    expect(await db.docReferencesToFiles(["src/foo.ts"], 10)).toEqual({ rows: [fileLink], total: 1 });
    expect(await db.docReferencesToSymbols(["Foo#bar"], 10)).toEqual({ rows: [], total: 0 });
  });

  it("pages the symbol and file reads in doc order, total counting every match", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/z.md", "h", [edge("docs/z.md", 2)]),
      write("docs/a.md", "h", [edge("docs/a.md", 30), edge("docs/a.md", 4, { targetSymbolId: "Baz#qux" })]),
      write("docs/m.md", "h", [edge("docs/m.md", 9, { targetRelPath: "src/other.ts", targetSymbolId: "Other#x" })]),
    ]);

    const symbols = await db.docReferencesToSymbols(["Foo#bar", "Baz#qux"], 2);
    expect(symbols.total).toBe(3);
    expect(symbols.rows.map((r) => [r.docRelPath, r.sectionStart])).toEqual([
      ["docs/a.md", 4],
      ["docs/a.md", 30],
    ]);

    const files = await db.docReferencesToFiles(["src/foo.ts", "src/other.ts"], 10);
    expect(files.total).toBe(4);
    expect(files.rows.map((r) => r.docRelPath)).toEqual(["docs/a.md", "docs/a.md", "docs/m.md", "docs/z.md"]);
  });

  it("answers an empty id list with an empty page", async () => {
    await db.replaceDocReferenceFiles([write("docs/a.md", "h", [edge("docs/a.md", 1)])]);

    expect(await db.docReferencesToSymbols([], 10)).toEqual({ rows: [], total: 0 });
    expect(await db.docReferencesToFiles([], 10)).toEqual({ rows: [], total: 0 });
  });

  it("filters broken references by doc file when asked", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", "h", [], [broken("docs/a.md", 8, "Gone#x"), broken("docs/a.md", 2, "src/gone.ts")]),
      write("docs/b.md", "h", [], [broken("docs/b.md", 1, "Missing")]),
    ]);

    const all = await db.docBrokenReferences({ limit: 2 });
    expect(all.total).toBe(3);
    expect(all.rows.map((r) => [r.docRelPath, r.sectionStart])).toEqual([
      ["docs/a.md", 2],
      ["docs/a.md", 8],
    ]);

    const onlyB = await db.docBrokenReferences({ docRelPaths: ["docs/b.md"], limit: 10 });
    expect(onlyB).toEqual({ rows: [broken("docs/b.md", 1, "Missing")], total: 1 });
  });

  it("reads the stored edges of the named doc files, paged (kv08a T8)", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", "h", [edge("docs/a.md", 8), edge("docs/a.md", 2, { mention: "Foo" })]),
      write("docs/b.md", "h", [edge("docs/b.md", 1)]),
      write("docs/c.md", "h", [edge("docs/c.md", 1)]),
    ]);

    const page = await db.docReferenceEdgesOf({ docRelPaths: ["docs/a.md", "docs/b.md"], limit: 2 });
    expect(page.total).toBe(3);
    expect(page.rows).toEqual([edge("docs/a.md", 2, { mention: "Foo" }), edge("docs/a.md", 8)]);

    expect(await db.docReferenceEdgesOf({ docRelPaths: ["docs/c.md"], limit: 10 })).toEqual({
      rows: [edge("docs/c.md", 1)],
      total: 1,
    });
    expect(await db.docReferenceEdgesOf({ docRelPaths: [], limit: 10 })).toEqual({ rows: [], total: 0 });
  });

  it("deletes exactly the named doc files", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", "h", [edge("docs/a.md", 1)], [broken("docs/a.md", 1, "x")]),
      write("docs/b.md", "h", [edge("docs/b.md", 1)]),
    ]);

    await db.deleteDocReferenceFiles(["docs/a.md"]);

    expect(await db.storedDocReferenceFiles()).toEqual([{ relPath: "docs/b.md", contentHash: "h" }]);
    expect((await db.docReferencesToSymbols(["Foo#bar"], 10)).rows.map((r) => r.docRelPath)).toEqual(["docs/b.md"]);
    expect((await db.docBrokenReferences({ limit: 10 })).total).toBe(0);
  });

  it("summarises files, edges, broken rows and the doc files carrying them", async () => {
    expect(await db.docReferenceSummary()).toEqual({ docFiles: 0, edges: 0, broken: 0, brokenDocFiles: 0 });

    await db.replaceDocReferenceFiles([
      write("docs/a.md", "h", [edge("docs/a.md", 1), edge("docs/a.md", 2)], [broken("docs/a.md", 1, "x")]),
      write("docs/b.md", "h", [], [broken("docs/b.md", 1, "y"), broken("docs/b.md", 3, "z")]),
      write("docs/c.md", "h", []),
    ]);

    expect(await db.docReferenceSummary()).toEqual({ docFiles: 3, edges: 2, broken: 3, brokenDocFiles: 2 });
  });

  it("keeps the meta row a singleton that a second write replaces", async () => {
    expect(await db.readDocReferenceMeta()).toBeUndefined();

    await db.writeDocReferenceMeta({ revision: 1, symbolFingerprint: "fp1", builtAt: "2026-12-19T00:00:00Z" });
    await db.writeDocReferenceMeta({ revision: 2, symbolFingerprint: "fp2", builtAt: "2026-12-19T01:00:00Z" });

    expect(await db.readDocReferenceMeta()).toEqual({
      revision: 2,
      symbolFingerprint: "fp2",
      builtAt: "2026-12-19T01:00:00Z",
    });
    const rows = await db.queryAll<{ n: number }>("SELECT CAST(count(*) AS INTEGER) AS n FROM cg_doc_meta");
    expect(rows[0]?.n).toBe(1);
  });
});
