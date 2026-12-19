/**
 * DocDriftQuery (bd tea-rags-mcp-ltqx3, spec decisions 1, 6, 7): the
 * `review_docs` audit and the `acknowledge_doc_sections` command, read against
 * a real migrated codegraph database.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../src/core/adapters/duckdb/client.js";
import type { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { DocDriftQuery } from "../../../../../src/core/api/internal/ops/doc-drift-ops.js";
import { InvalidParameterError } from "../../../../../src/core/api/public/errors.js";
import type {
  DocBrokenReferenceRow,
  DocReferenceEdgeRow,
  DocSectionTargetStamp,
} from "../../../../../src/core/contracts/types/codegraph-storage.js";
import type { CollectionEntry, RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";
import { DATABASE_MIGRATIONS } from "../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../src/core/domains/maintenance/migration/database/runner.js";
import {
  encodeDocTargetKey,
  encodeHistoricalStamp,
} from "../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const SYM = encodeDocTargetKey({ kind: "symbol", relPath: "src/foo.ts", symbolId: "Foo#bar" });
const FILE = encodeDocTargetKey({ kind: "file", relPath: "src/x.ts" });
const LIVE = "docs/guide.md";
const PLAN = "docs/superpowers/plans/2026-01-01-old.md";

const stamp = (
  doc: string,
  headingPath: string[],
  ordinal: number,
  key: string,
  hash: string,
): DocSectionTargetStamp => ({
  docRelPath: doc,
  headingPath,
  sectionOrdinal: ordinal,
  sectionTextHash: `${doc}:${headingPath.join("/")}:${ordinal}`,
  targetKey: key,
  stampedHash: hash,
});

const edge = (
  doc: string,
  headingPath: string[],
  start: number,
  end: number,
  target: { symbolId: string | null; relPath: string },
): DocReferenceEdgeRow => ({
  docRelPath: doc,
  sectionStart: start,
  sectionEnd: end,
  headingPath,
  kind: target.symbolId === null ? "link" : "symbol",
  mention: target.symbolId ?? target.relPath,
  targetSymbolId: target.symbolId,
  targetRelPath: target.relPath,
  resolution: "exact",
});

const broken = (doc: string, mention: string): DocBrokenReferenceRow => ({
  docRelPath: doc,
  sectionStart: 3,
  sectionEnd: 4,
  headingPath: ["Guide"],
  kind: "link",
  mention,
});

const registry: RegistryLookup = {
  findByName: () => null,
  findByPath: () => null,
  list: () => [],
  get: () => null,
};

describe("DocDriftQuery (bd tea-rags-mcp-ltqx3)", () => {
  let dir: string;
  let db: DuckDbGraphClient;
  let query: DocDriftQuery;
  const addr = { collection: "code_t" };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "doc-drift-ops-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    // The ops closes every handle it acquires; the test keeps the database open.
    const handleDb = Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined });
    const pool = {
      acquireReader: async () => ({ graphDb: handleDb }),
      hasDatabase: () => true,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    query = new DocDriftQuery({ pool, collectionRegistry: registry });

    // A live doc with two dirty sections (the lower one first in the store's
    // heading order) and one clean one; an archive plan with one dirty section.
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: LIVE, contentHash: "g" },
        edges: [
          edge(LIVE, ["Guide", "Usage"], 10, 20, { symbolId: "Foo#bar", relPath: "src/foo.ts" }),
          edge(LIVE, ["Guide", "Alpha"], 30, 40, { symbolId: null, relPath: "src/x.ts" }),
          edge(LIVE, ["Guide", "Clean"], 50, 60, { symbolId: "Foo#bar", relPath: "src/foo.ts" }),
        ],
        broken: [broken(LIVE, "gone.ts"), broken(LIVE, "missing.ts")],
        sectionStamps: [
          stamp(LIVE, ["Guide", "Usage"], 0, SYM, "old"),
          stamp(LIVE, ["Guide", "Alpha"], 0, FILE, "old"),
          stamp(LIVE, ["Guide", "Clean"], 0, SYM, "new-sym"),
        ],
      },
      {
        file: { relPath: PLAN, contentHash: "p" },
        edges: [edge(PLAN, ["Plan"], 1, 9, { symbolId: "Foo#bar", relPath: "src/foo.ts" })],
        broken: [broken(PLAN, "old.ts")],
        sectionStamps: [stamp(PLAN, ["Plan"], 0, SYM, "old")],
      },
      { file: { relPath: "docs/loose.md", contentHash: "l" }, edges: [], broken: [] },
      { file: { relPath: "docs/superpowers/specs/loose.md", contentHash: "s" }, edges: [], broken: [] },
    ]);
    await db.replaceDocTargetHashes(
      [
        { targetKey: SYM, targetHash: "new-sym" },
        { targetKey: FILE, targetHash: "new-file" },
      ],
      [],
    );
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("leaves archive docs out by default and lists every kind", async () => {
    const report = await query.reviewDocs(addr);
    expect(report.dirty?.rows.map((r) => r.docRelPath)).toEqual([LIVE, LIVE]);
    expect(report.dirty?.total).toBe(2);
    expect(report.broken?.rows.map((r) => r.docRelPath)).toEqual([LIVE]);
    expect(report.broken?.rows[0]?.references.map((r) => r.mention)).toEqual(["gone.ts", "missing.ts"]);
    expect(report.unlinked?.rows).toEqual([{ docRelPath: "docs/loose.md" }]);
  });

  it("includeArchive brings the archive docs back", async () => {
    const report = await query.reviewDocs({ ...addr, includeArchive: true });
    expect(report.dirty?.rows.map((r) => r.docRelPath)).toEqual([PLAN, LIVE, LIVE].sort());
    expect(report.broken?.total).toBe(2);
    expect(report.unlinked?.rows.map((r) => r.docRelPath)).toEqual([
      "docs/loose.md",
      "docs/superpowers/specs/loose.md",
    ]);
  });

  it("answers only the requested kinds", async () => {
    const report = await query.reviewDocs({ ...addr, kinds: ["broken"] });
    expect(Object.keys(report)).toEqual(["broken"]);
  });

  it("adds each dirty section's line range, decodes its changed targets, sorts by doc then line", async () => {
    const report = await query.reviewDocs({ ...addr, kinds: ["dirty"] });
    expect(report.dirty?.rows).toEqual([
      {
        docRelPath: LIVE,
        headingPath: ["Guide", "Usage"],
        ordinal: 0,
        startLine: 10,
        endLine: 20,
        changedTargets: [{ kind: "symbol", relPath: "src/foo.ts", symbolId: "Foo#bar" }],
      },
      {
        docRelPath: LIVE,
        headingPath: ["Guide", "Alpha"],
        ordinal: 0,
        startLine: 30,
        endLine: 40,
        changedTargets: [{ kind: "file", relPath: "src/x.ts" }],
      },
    ]);
  });

  it("names the cause of a historical first stamp: the target commit and both dates", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const historical = encodeHistoricalStamp({
      targetCommit: sha,
      targetTime: Date.parse("2026-11-02T10:00:00Z") / 1000,
      sectionTime: Date.parse("2026-03-01T08:00:00Z") / 1000,
    });
    const doc = "docs/history.md";
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: doc, contentHash: "h" },
        edges: [edge(doc, ["History"], 1, 5, { symbolId: "Foo#bar", relPath: "src/foo.ts" })],
        broken: [],
        sectionStamps: [stamp(doc, ["History"], 0, SYM, historical)],
      },
    ]);
    const report = await query.reviewDocs({ ...addr, kinds: ["dirty"] });
    expect(report.dirty?.rows.find((r) => r.docRelPath === doc)?.changedTargets).toEqual([
      {
        kind: "symbol",
        relPath: "src/foo.ts",
        symbolId: "Foo#bar",
        cause: "target changed after section was written",
        targetCommit: "0123456",
        targetCommitDate: "2026-11-02",
        sectionDate: "2026-03-01",
      },
    ]);
  });

  it("pages each kind and marks a short page truncated", async () => {
    const first = await query.reviewDocs({ ...addr, kinds: ["dirty"], limit: 1 });
    expect(first.dirty).toMatchObject({ total: 2, truncated: true });
    expect(first.dirty?.rows.map((r) => r.startLine)).toEqual([10]);
    const second = await query.reviewDocs({ ...addr, kinds: ["dirty"], limit: 1, offset: 1 });
    expect(second.dirty).toMatchObject({ total: 2, truncated: false });
    expect(second.dirty?.rows.map((r) => r.startLine)).toEqual([30]);
  });

  it("names the offset of the first withheld row on a truncated page only (bd tea-rags-mcp-e5eh5)", async () => {
    const first = await query.reviewDocs({ ...addr, kinds: ["dirty"], limit: 1 });
    expect(first.dirty?.nextOffset).toBe(1);
    const second = await query.reviewDocs({ ...addr, kinds: ["dirty"], limit: 1, offset: 1 });
    expect(second.dirty).not.toHaveProperty("nextOffset");
  });

  it("acknowledges the named sections, after which they are no longer dirty", async () => {
    const result = await query.acknowledgeDocSections({
      ...addr,
      sections: [{ docRelPath: LIVE, headingPath: ["Guide", "Usage"] }],
    });
    expect(result).toEqual({ sections: 1, stamps: 1 });
    const report = await query.reviewDocs({ ...addr, kinds: ["dirty"] });
    expect(report.dirty?.rows.map((r) => r.headingPath)).toEqual([["Guide", "Alpha"]]);
  });

  it("refuses a call naming an unknown section and writes nothing", async () => {
    const call = query.acknowledgeDocSections({
      ...addr,
      sections: [
        { docRelPath: LIVE, headingPath: ["Guide", "Usage"] },
        { docRelPath: LIVE, headingPath: ["Guide", "Nope"], ordinal: 2 },
      ],
    });
    await expect(call).rejects.toThrow(InvalidParameterError);
    await expect(call).rejects.toThrow(/Guide > Nope/u);
    const report = await query.reviewDocs({ ...addr, kinds: ["dirty"] });
    expect(report.dirty?.total).toBe(2);
  });

  it("reports a cited directory whose membership changed as a directory target (bd tea-rags-mcp-bwilt)", async () => {
    const dirKey = encodeDocTargetKey({ kind: "directory", relPath: "pkg" });
    const doc = "docs/layout.md";
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: doc, contentHash: "d" },
        edges: [edge(doc, ["Layout"], 1, 5, { symbolId: null, relPath: "pkg" })],
        broken: [],
        sectionStamps: [stamp(doc, ["Layout"], 0, dirKey, "old-members")],
      },
    ]);
    await db.replaceDocTargetHashes(
      [
        { targetKey: SYM, targetHash: "new-sym" },
        { targetKey: FILE, targetHash: "new-file" },
        { targetKey: dirKey, targetHash: "new-members" },
      ],
      [],
    );
    const report = await query.reviewDocs({ ...addr, kinds: ["dirty"] });
    expect(report.dirty?.rows.find((r) => r.docRelPath === doc)?.changedTargets).toEqual([
      { kind: "directory", relPath: "pkg", cause: "directory membership changed" },
    ]);
    // The symbol and file kinds are unchanged by the third kind.
    expect(report.dirty?.rows.find((r) => r.startLine === 10)?.changedTargets).toEqual([
      { kind: "symbol", relPath: "src/foo.ts", symbolId: "Foo#bar" },
    ]);
    expect(report.dirty?.rows.find((r) => r.startLine === 30)?.changedTargets).toEqual([
      { kind: "file", relPath: "src/x.ts" },
    ]);
  });

  it("a section dirty only through a directory target keeps its line range (bd tea-rags-mcp-bwilt)", async () => {
    const dirKey = encodeDocTargetKey({ kind: "directory", relPath: "pkg" });
    const doc = "docs/layout.md";
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: doc, contentHash: "d" },
        edges: [edge(doc, ["Layout"], 3, 7, { symbolId: null, relPath: "pkg" })],
        broken: [],
        sectionStamps: [stamp(doc, ["Layout"], 0, dirKey, "old-members")],
      },
    ]);
    await db.replaceDocTargetHashes([{ targetKey: dirKey, targetHash: "new-members" }], []);

    const report = await query.reviewDocs({ ...addr, kinds: ["dirty"] });

    expect(report.dirty?.rows.find((r) => r.docRelPath === doc)).toMatchObject({ startLine: 3, endLine: 7 });
  });
});

describe("DocDriftQuery — a docs child without a graph (bd tea-rags-mcp-8q6st)", () => {
  it("names main instead of answering empty", async () => {
    const child: CollectionEntry = {
      name: "proj-docs",
      collectionName: "code_child",
      parent: "code_main",
      childName: "docs",
    } as unknown as CollectionEntry;
    const childRegistry: RegistryLookup = { ...registry, get: (name) => (name === "code_child" ? child : null) };
    const pool = {
      acquireReader: async () => {
        throw new Error("no database");
      },
      hasDatabase: () => false,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    const report = await new DocDriftQuery({ pool, collectionRegistry: childRegistry }).reviewDocs({
      collection: "code_child",
    });
    expect(report.empty).toMatchObject({ reason: "notBuilt", inCollection: "main" });
  });
});
