/**
 * The doc reference store's drift rows (bd tea-rags-mcp-ltqx3): per-section
 * target stamps replaced and dropped with the doc, the current target hashes,
 * the dirty join (a stamp differing from its target's current hash), the
 * acknowledgement that rewrites stamps, and the paged audit reads.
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
  DocSectionTargetStamp,
} from "../../../../src/core/contracts/types/codegraph.js";
import { DATABASE_MIGRATIONS } from "../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../src/core/domains/maintenance/migration/database/runner.js";

const stamp = (
  docRelPath: string,
  headingPath: string[],
  sectionOrdinal: number,
  targetKey: string,
  stampedHash: string,
): DocSectionTargetStamp => ({
  docRelPath,
  headingPath,
  sectionOrdinal,
  sectionTextHash: `${docRelPath}:${headingPath.join("/")}:${sectionOrdinal}`,
  targetKey,
  stampedHash,
});

const edge = (docRelPath: string): DocReferenceEdgeRow => ({
  docRelPath,
  sectionStart: 1,
  sectionEnd: 5,
  headingPath: ["Guide"],
  kind: "symbol",
  mention: "Foo#bar",
  targetSymbolId: "Foo#bar",
  targetRelPath: "src/foo.ts",
  resolution: "exact",
});

const broken = (docRelPath: string, mention: string): DocBrokenReferenceRow => ({
  docRelPath,
  sectionStart: 1,
  sectionEnd: 5,
  headingPath: ["Guide"],
  kind: "link",
  mention,
});

const write = (
  relPath: string,
  parts: { stamps?: DocSectionTargetStamp[]; edges?: DocReferenceEdgeRow[]; broken?: DocBrokenReferenceRow[] },
): DocReferenceFileWrite => ({
  file: { relPath, contentHash: `${relPath}#h` },
  edges: parts.edges ?? [],
  broken: parts.broken ?? [],
  ...(parts.stamps ? { sectionStamps: parts.stamps } : {}),
});

const NO_FILTER = { excludeGlobs: [], limit: 50, offset: 0 };

describe("DuckDbGraphClient — doc drift rows (bd tea-rags-mcp-ltqx3)", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-drift-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("replaces a doc's stamp rows on re-write and drops them with the doc", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", { stamps: [stamp("docs/a.md", ["A"], 0, "sym:Foo#bar", "h1")] }),
      write("docs/b.md", { stamps: [stamp("docs/b.md", ["B"], 0, "file:src/x.ts", "h2")] }),
    ]);
    await db.replaceDocReferenceFiles([
      write("docs/a.md", { stamps: [stamp("docs/a.md", ["A", "Usage"], 1, "sym:Foo#run", "h3")] }),
    ]);

    expect(await db.storedDocSectionStamps()).toEqual([
      stamp("docs/a.md", ["A", "Usage"], 1, "sym:Foo#run", "h3"),
      stamp("docs/b.md", ["B"], 0, "file:src/x.ts", "h2"),
    ]);
    expect(await db.storedDocSectionStamps(["docs/b.md"])).toEqual([
      stamp("docs/b.md", ["B"], 0, "file:src/x.ts", "h2"),
    ]);

    await db.deleteDocReferenceFiles(["docs/b.md"]);
    expect(await db.storedDocSectionStamps()).toEqual([stamp("docs/a.md", ["A", "Usage"], 1, "sym:Foo#run", "h3")]);
  });

  it("a write without stamps stores none, as for resolution keys", async () => {
    await db.replaceDocReferenceFiles([write("docs/c.md", { stamps: [stamp("docs/c.md", ["C"], 0, "k", "h")] })]);
    await db.replaceDocReferenceFiles([write("docs/c.md", {})]);

    expect(await db.storedDocSectionStamps()).toEqual([]);
    expect(await db.storedDocSectionStamps([])).toEqual([]);
  });

  it("replaces target hashes by key and removes the named keys", async () => {
    await db.replaceDocTargetHashes(
      [
        { targetKey: "k1", targetHash: "a" },
        { targetKey: "k2", targetHash: "b" },
        { targetKey: "k3", targetHash: "c" },
      ],
      [],
    );
    await db.replaceDocTargetHashes([{ targetKey: "k1", targetHash: "a2" }], ["k3"]);

    expect(await db.listDocTargetHashes()).toEqual([
      { targetKey: "k1", targetHash: "a2" },
      { targetKey: "k2", targetHash: "b" },
    ]);
    expect(await db.listDocTargetHashes(["k2", "k3"])).toEqual([{ targetKey: "k2", targetHash: "b" }]);
    expect(await db.listDocTargetHashes([])).toEqual([]);
  });

  it("a section is dirty when a stamp differs from its target's current hash, never when the target has no hash", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", {
        stamps: [
          stamp("docs/a.md", ["A"], 0, "k1", "old"),
          stamp("docs/a.md", ["A"], 0, "k2", "same"),
          stamp("docs/a.md", ["A", "Gone"], 0, "k-removed", "x"),
          stamp("docs/a.md", ["Z"], 1, "k2", "stale"),
        ],
      }),
      write("docs/b.md", { stamps: [stamp("docs/b.md", ["B"], 0, "k2", "same")] }),
    ]);
    await db.replaceDocTargetHashes(
      [
        { targetKey: "k1", targetHash: "new" },
        { targetKey: "k2", targetHash: "same" },
      ],
      [],
    );

    expect(await db.listDirtyDocSections(NO_FILTER)).toEqual({
      rows: [
        {
          docRelPath: "docs/a.md",
          headingPath: ["A"],
          sectionOrdinal: 0,
          changedTargets: [{ targetKey: "k1", stampedHash: "old", currentHash: "new" }],
        },
        {
          docRelPath: "docs/a.md",
          headingPath: ["Z"],
          sectionOrdinal: 1,
          changedTargets: [{ targetKey: "k2", stampedHash: "stale", currentHash: "same" }],
        },
      ],
      total: 2,
    });
  });

  it("pages dirty sections and filters them by pathPattern and excludeGlobs, total counting the filtered set", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", { stamps: [stamp("docs/a.md", ["A"], 0, "k", "old")] }),
      write("docs/b.md", { stamps: [stamp("docs/b.md", ["B"], 0, "k", "old")] }),
      write("docs/superpowers/plans/p.md", { stamps: [stamp("docs/superpowers/plans/p.md", ["P"], 0, "k", "old")] }),
      write("README.md", { stamps: [stamp("README.md", ["R"], 0, "k", "old")] }),
    ]);
    await db.replaceDocTargetHashes([{ targetKey: "k", targetHash: "new" }], []);

    const page = await db.listDirtyDocSections({
      pathPattern: "docs/**",
      excludeGlobs: ["docs/superpowers/plans/**"],
      limit: 1,
      offset: 1,
    });

    expect(page.total).toBe(2);
    expect(page.rows.map((r) => r.docRelPath)).toEqual(["docs/b.md"]);
    expect((await db.listDirtyDocSections(NO_FILTER)).total).toBe(4);
  });

  it("acknowledging a section rewrites its stamps from the current hashes and reports unknown sections", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", {
        stamps: [
          stamp("docs/a.md", ["A"], 0, "k1", "old"),
          stamp("docs/a.md", ["A"], 0, "k-removed", "kept"),
          stamp("docs/a.md", ["A"], 1, "k1", "old"),
          stamp("docs/a.md", ["B"], 0, "k1", "old"),
        ],
      }),
    ]);
    await db.replaceDocTargetHashes([{ targetKey: "k1", targetHash: "new" }], []);

    const ack = await db.acknowledgeDocSections([
      { docRelPath: "docs/a.md", headingPath: ["A"], sectionOrdinal: 0 },
      { docRelPath: "docs/a.md", headingPath: ["Nope"] },
    ]);

    expect(ack).toEqual({
      sections: 1,
      stamps: 1,
      unknown: [{ docRelPath: "docs/a.md", headingPath: ["Nope"] }],
    });
    expect(await db.storedDocSectionStamps()).toEqual([
      stamp("docs/a.md", ["A"], 0, "k-removed", "kept"),
      stamp("docs/a.md", ["A"], 0, "k1", "new"),
      stamp("docs/a.md", ["A"], 1, "k1", "old"),
      stamp("docs/a.md", ["B"], 0, "k1", "old"),
    ]);
  });

  it("acknowledging a heading path without an ordinal covers every ordinal of it", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", {
        stamps: [
          stamp("docs/a.md", ["A"], 0, "k1", "old"),
          stamp("docs/a.md", ["A"], 1, "k1", "old"),
          stamp("docs/a.md", ["B"], 0, "k1", "old"),
        ],
      }),
    ]);
    await db.replaceDocTargetHashes([{ targetKey: "k1", targetHash: "new" }], []);

    expect(await db.acknowledgeDocSections([{ docRelPath: "docs/a.md", headingPath: ["A"] }])).toEqual({
      sections: 2,
      stamps: 2,
      unknown: [],
    });
    expect((await db.listDirtyDocSections(NO_FILTER)).rows.map((r) => r.headingPath)).toEqual([["B"]]);
  });

  it("lists stored broken references grouped by doc, total counting docs", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", { broken: [broken("docs/a.md", "src/x.ts"), broken("docs/a.md", "src/y.ts")] }),
      write("docs/b.md", { broken: [broken("docs/b.md", "src/z.ts")] }),
      write("docs/c.md", { edges: [edge("docs/c.md")] }),
      write("docs/superpowers/specs/s.md", { broken: [broken("docs/superpowers/specs/s.md", "src/q.ts")] }),
    ]);

    const page = await db.listStoredBrokenDocReferences({
      excludeGlobs: ["docs/superpowers/specs/**"],
      limit: 1,
      offset: 0,
    });

    expect(page).toEqual({
      rows: [
        { docRelPath: "docs/a.md", references: [broken("docs/a.md", "src/x.ts"), broken("docs/a.md", "src/y.ts")] },
      ],
      total: 2,
    });
    expect((await db.listStoredBrokenDocReferences({ pathPattern: "docs/b.md", ...NO_FILTER })).rows).toEqual([
      { docRelPath: "docs/b.md", references: [broken("docs/b.md", "src/z.ts")] },
    ]);
  });

  it("lists docs with no edge to code, total counting the filtered docs", async () => {
    await db.replaceDocReferenceFiles([
      write("docs/a.md", { edges: [edge("docs/a.md")] }),
      write("docs/b.md", { broken: [broken("docs/b.md", "src/z.ts")] }),
      write("docs/c.md", {}),
      write("docs/superpowers/plans/p.md", {}),
    ]);

    expect(await db.listUnlinkedDocs({ excludeGlobs: ["docs/superpowers/plans/**"], limit: 1, offset: 1 })).toEqual({
      rows: [{ docRelPath: "docs/c.md" }],
      total: 2,
    });
    expect((await db.listUnlinkedDocs(NO_FILTER)).total).toBe(3);
  });
});
