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
import { DocDriftQuery, type DocDriftQueryDeps } from "../../../../../src/core/api/internal/ops/doc-drift-ops.js";
import { MarkdownDocSectionSplitter } from "../../../../../src/core/api/internal/ops/markdown-doc-section-splitter.js";
import { docReferencesSectionProvider } from "../../../../../src/core/api/internal/ops/review-sections/doc-references-section.js";
import type { ReviewSectionContext } from "../../../../../src/core/api/internal/ops/review-sections/index.js";
import type { DocDriftKind } from "../../../../../src/core/api/public/dto/doc-drift.js";
import type { DocReferencesSectionPayload } from "../../../../../src/core/api/public/dto/review.js";
import { AmbiguousDocSectionsError, InvalidParameterError } from "../../../../../src/core/api/public/errors.js";
import type {
  DocBrokenReferenceRow,
  DocReferenceEdgeRow,
  DocSectionTargetStamp,
} from "../../../../../src/core/contracts/types/codegraph-storage.js";
import type { EnvVariableReadFact, SymbolDefinition } from "../../../../../src/core/contracts/types/codegraph.js";
import type { CollectionEntry, RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";
import { DATABASE_MIGRATIONS } from "../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../src/core/domains/maintenance/migration/database/runner.js";
import {
  directoryMembershipHash,
  DOC_REFERENCE_REVISION,
  docSectionTargets,
  encodeDocTargetKey,
  encodeHistoricalStamp,
  stampDocSections,
  symbolBodyHash,
} from "../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { fileContentHash } from "../../../../../src/core/primitives/ids/index.js";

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

  describe("undocumentedEnv (bd tea-rags-mcp-rgogz)", () => {
    const envRead = (name: string, line = 1): EnvVariableReadFact => ({
      name,
      isAlias: false,
      line,
      expression: `process.env.${name}`,
    });
    const track = async (...relPaths: string[]) => {
      for (const relPath of relPaths) {
        await db.upsertFile({ relPath, language: "typescript" }, { fileEdges: [], methodEdges: [] });
      }
    };
    const buildReads = async () => {
      await track("src/a.ts", "src/b.ts", "scripts/c.ts");
      await db.replaceEnvVariableReadsBulk([
        { relPath: "src/a.ts", rows: [envRead("POOL_SIZE", 4), envRead("POOL_TTL", 5), envRead("POOL_TTL", 9)] },
        { relPath: "src/b.ts", rows: [{ ...envRead("POOL_TTL", 2), symbolId: "open" }, envRead("POOL_TTL", 3)] },
        { relPath: "scripts/c.ts", rows: [envRead("KNOB")] },
      ]);
      await db.replaceEnvSampleNames([{ relPath: ".env.example", name: "POOL_SIZE" }]);
      await db.writeDocReferenceMeta({ revision: DOC_REFERENCE_REVISION, symbolFingerprint: "f", builtAt: "t" });
    };

    it("says notBuilt, never an empty all-documented page, for an index without env reads", async () => {
      expect((await query.reviewDocs(addr)).undocumentedEnv).toEqual({
        rows: [],
        total: 0,
        truncated: false,
        notBuilt: true,
      });
      expect(DocDriftQuery.empty({}).undocumentedEnv).toMatchObject({ total: 0, notBuilt: true });
    });

    it("lists names with at most three reads, forgotten siblings first", async () => {
      await buildReads();
      expect((await query.reviewDocs(addr)).undocumentedEnv).toEqual({
        rows: [
          {
            name: "POOL_TTL",
            familyDocumented: true,
            reads: [
              { relPath: "src/a.ts", line: 5 },
              { relPath: "src/a.ts", line: 9 },
              { relPath: "src/b.ts", line: 2, symbolId: "open" },
            ],
            readsTotal: 4,
          },
          { name: "KNOB", reads: [{ relPath: "scripts/c.ts", line: 1 }] },
        ],
        total: 2,
        truncated: false,
      });
    });

    it("pathPattern filters by the reading file; limit and offset page", async () => {
      await buildReads();
      const kinds: DocDriftKind[] = ["undocumentedEnv"];
      const scoped = await query.reviewDocs({ ...addr, kinds, pathPattern: "src/b.ts" });
      expect(scoped.undocumentedEnv?.rows).toEqual([
        {
          name: "POOL_TTL",
          familyDocumented: true,
          reads: [
            { relPath: "src/b.ts", line: 2, symbolId: "open" },
            { relPath: "src/b.ts", line: 3 },
          ],
        },
      ]);
      const first = await query.reviewDocs({ ...addr, kinds, limit: 1 });
      expect(first.undocumentedEnv).toMatchObject({ total: 2, truncated: true, nextOffset: 1 });
      const second = await query.reviewDocs({ ...addr, kinds, limit: 1, offset: 1 });
      expect(second.undocumentedEnv?.rows.map((row) => row.name)).toEqual(["KNOB"]);
    });

    it("names the coverage while some files' reads are not collected", async () => {
      await buildReads();
      await track("src/late.ts");
      expect((await query.reviewDocs(addr)).undocumentedEnv).toMatchObject({
        total: 2,
        coveredFiles: 3,
        trackedFiles: 4,
      });
    });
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

  it("reports changed surface and lines targets under their own kinds (bd tea-rags-mcp-bwilt.2)", async () => {
    const surfaceKey = encodeDocTargetKey({ kind: "surface", relPath: "src/foo.ts", symbolId: "Foo" });
    const linesKey = encodeDocTargetKey({ kind: "lines", relPath: "src/x.ts", startLine: 40, endLine: 58 });
    const doc = "docs/shapes.md";
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: doc, contentHash: "s" },
        edges: [edge(doc, ["Shapes"], 1, 5, { symbolId: "Foo", relPath: "src/foo.ts" })],
        broken: [],
        sectionStamps: [
          stamp(doc, ["Shapes"], 0, surfaceKey, "old-surface"),
          stamp(doc, ["Shapes"], 0, linesKey, "old-lines"),
        ],
      },
    ]);
    await db.replaceDocTargetHashes(
      [
        { targetKey: surfaceKey, targetHash: "new-surface" },
        { targetKey: linesKey, targetHash: "new-lines" },
      ],
      [],
    );

    const report = await query.reviewDocs({ ...addr, kinds: ["dirty"] });

    expect(report.dirty?.rows.find((r) => r.docRelPath === doc)?.changedTargets).toEqual(
      expect.arrayContaining([
        { kind: "surface", relPath: "src/foo.ts", symbolId: "Foo", cause: "member surface changed" },
        { kind: "lines", relPath: "src/x.ts", startLine: 40, endLine: 58 },
      ]),
    );
    expect(report.dirty?.rows.find((r) => r.docRelPath === doc)?.changedTargets).toHaveLength(2);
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

describe("DocDriftQuery — a review_changes row's fields acknowledge its section (bd tea-rags-mcp-lg9o5)", () => {
  const DOC = "docs/steps.md";
  // Two "Steps" sections; only the second cites src/x.ts, so its stored ordinal is 1.
  const TEXT = ["## Steps", "intro", "## Steps", "see src/x.ts", ""].join("\n");
  const splitter = {
    split: async (relPath: string, content: string) => {
      const lines = content.split("\n");
      return [
        { relPath, headingPath: ["Steps"], startLine: 1, endLine: 2, text: lines.slice(0, 2).join("\n") },
        { relPath, headingPath: ["Steps"], startLine: 3, endLine: 5, text: lines.slice(2).join("\n") },
      ];
    },
  };
  let dir: string;
  let db: DuckDbGraphClient;
  let query: DocDriftQuery;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "doc-drift-roundtrip-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    const handleDb = Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined });
    const pool = {
      acquireReader: async () => ({ graphDb: handleDb }),
      hasDatabase: () => true,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    query = new DocDriftQuery({ pool, collectionRegistry: registry });
    const sections = await splitter.split(DOC, TEXT);
    const citing = edge(DOC, ["Steps"], 3, 5, { symbolId: null, relPath: "src/x.ts" });
    const targets = docSectionTargets(
      sections.map((section) => ({ section, edges: section.startLine === 3 ? [citing] : [] })),
      () => true,
    );
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: DOC, contentHash: fileContentHash(TEXT) },
        edges: [citing],
        broken: [],
        sectionStamps: stampDocSections(DOC, targets, [], () => "old"),
      },
    ]);
    await db.replaceDocTargetHashes([{ targetKey: FILE, targetHash: "new-file" }], []);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("acknowledges with {docRelPath, headingPath, ordinal} copied from the referencing row", async () => {
    const context = {
      scope: {
        workTree: "/w",
        base: "HEAD",
        mergeBase: "mb",
        notices: [],
        changedFiles: 1,
        wholeFiles: 0,
        files: ["src/x.ts"],
        touchedFiles: new Set(["src/x.ts"]),
        addedRanges: new Map(),
        nonProduction: new Set(),
      },
      graphDb: db,
      readTreeFileText: (relPath: string) => (relPath === DOC ? TEXT : undefined),
      docSectionSplitter: splitter,
      addressing: {},
      collectionName: "c",
      windowMonths: 6,
      diffRequest: {},
    } as unknown as ReviewSectionContext;
    const payload = (await docReferencesSectionProvider.run(context)) as DocReferencesSectionPayload;
    const [row] = payload.referencing;
    expect(row).toMatchObject({ docRelPath: DOC, headingPath: ["Steps"], ordinal: 1 });
    const result = await query.acknowledgeDocSections({
      collection: "code_t",
      sections: [{ docRelPath: row.docRelPath, headingPath: row.headingPath, ordinal: row.ordinal }],
    });
    expect(result).toEqual({ sections: 1, stamps: 1 });
    const report = await query.reviewDocs({ collection: "code_t", kinds: ["dirty"] });
    expect(report.dirty?.total).toBe(0);
  });
});

describe("DocDriftQuery — acknowledging against the request's working tree (bd tea-rags-mcp-31pvm)", () => {
  const FOO = "src/foo.ts";
  const OLD = ["export class Foo {", "  bar() { return 1; }", "}", ""].join("\n");
  const NEW = ["// moved down", "export class Foo {", "  bar() { return 2; }", "}", ""].join("\n");
  const BAR = encodeDocTargetKey({ kind: "symbol", relPath: FOO, symbolId: "Foo#bar" });
  const DIR = encodeDocTargetKey({ kind: "directory", relPath: "pkg" });
  const DOC = "docs/guide.md";
  const def = (symbolId: string, relPath: string, startLine: number, endLine: number): SymbolDefinition => ({
    symbolId,
    fqName: symbolId,
    shortName: symbolId.split("#").at(-1) ?? symbolId,
    relPath,
    scope: [],
    symbolKind: "class",
    startLine,
    endLine,
  });
  let dir: string;
  let db: DuckDbGraphClient;
  let pool: Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
  const addr = { collection: "code_t" };

  /** A tree view over `files` (relPath → text, null = deleted) whose walked definitions are `defs`. */
  const treeOf =
    (files: Record<string, string | null>, defs: SymbolDefinition[] = []): DocDriftQueryDeps["readDocTargetTree"] =>
    async () => ({
      changedPaths: new Set(Object.keys(files).filter((relPath) => files[relPath] !== null)),
      deletedPaths: new Set(Object.keys(files).filter((relPath) => files[relPath] === null)),
      readFile: async (relPath) => files[relPath] ?? undefined,
      definitionsOf: (relPath) => defs.filter((d) => d.relPath === relPath),
    });
  const queryWith = (readDocTargetTree: DocDriftQueryDeps["readDocTargetTree"]) =>
    new DocDriftQuery({ pool, collectionRegistry: registry, readDocTargetTree });
  const stampOf = async (key: string) =>
    (await db.storedDocSectionStamps([DOC])).find((s) => s.targetKey === key)?.stampedHash;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "doc-drift-tree-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    const handleDb = Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined });
    pool = {
      acquireReader: async () => ({ graphDb: handleDb }),
      hasDatabase: () => true,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: DOC, contentHash: "g" },
        edges: [
          edge(DOC, ["Guide", "Usage"], 10, 20, { symbolId: "Foo#bar", relPath: FOO }),
          edge(DOC, ["Guide", "Layout"], 30, 40, { symbolId: null, relPath: "pkg" }),
          edge(DOC, ["Guide", "Other"], 50, 60, { symbolId: null, relPath: "src/x.ts" }),
        ],
        broken: [],
        sectionStamps: [
          stamp(DOC, ["Guide", "Usage"], 0, BAR, "old"),
          stamp(DOC, ["Guide", "Layout"], 0, DIR, "old-members"),
          stamp(DOC, ["Guide", "Other"], 0, FILE, "old"),
        ],
      },
    ]);
    await db.replaceDocTargetHashes(
      [
        { targetKey: BAR, targetHash: symbolBodyHash(OLD, [{ startLine: 1, endLine: 3 }]) },
        { targetKey: DIR, targetHash: "index-members" },
        { targetKey: FILE, targetHash: "index-file" },
      ],
      [],
    );
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("stamps a symbol the tree edited with its tree body hash, which the next index leaves clean", async () => {
    const query = queryWith(treeOf({ [FOO]: NEW }, [def("Foo#bar", FOO, 2, 4)]));
    await query.acknowledgeDocSections({ ...addr, sections: [{ docRelPath: DOC, headingPath: ["Guide", "Usage"] }] });
    const treeHash = symbolBodyHash(NEW, [{ startLine: 2, endLine: 4 }]);
    expect(await stampOf(BAR)).toBe(treeHash);
    // The next index re-hashes the target from the same text: the section stays clean.
    await db.replaceDocTargetHashes([{ targetKey: BAR, targetHash: treeHash }], []);
    const report = await query.reviewDocs({ ...addr, kinds: ["dirty"] });
    expect(report.dirty?.rows.map((r) => r.headingPath)).not.toContainEqual(["Guide", "Usage"]);
  });

  it("keeps the index hash for a target the tree delta does not touch", async () => {
    const query = queryWith(treeOf({ [FOO]: NEW }, [def("Foo#bar", FOO, 2, 4)]));
    await query.acknowledgeDocSections({ ...addr, sections: [{ docRelPath: DOC, headingPath: ["Guide", "Other"] }] });
    expect(await stampOf(FILE)).toBe("index-file");
  });

  it("refuses a section whose target the tree deleted, naming it, and writes nothing", async () => {
    const query = queryWith(treeOf({ [FOO]: null }));
    const call = query.acknowledgeDocSections({
      ...addr,
      sections: [
        { docRelPath: DOC, headingPath: ["Guide", "Other"] },
        { docRelPath: DOC, headingPath: ["Guide", "Usage"] },
      ],
    });
    await expect(call).rejects.toThrow(InvalidParameterError);
    await expect(call).rejects.toThrow(/Guide > Usage.*Foo#bar/u);
    expect(await stampOf(FILE)).toBe("old");
    expect(await stampOf(BAR)).toBe("old");
  });

  it("refuses a section citing a symbol the tree no longer defines", async () => {
    const query = queryWith(treeOf({ [FOO]: NEW }, []));
    const call = query.acknowledgeDocSections({
      ...addr,
      sections: [{ docRelPath: DOC, headingPath: ["Guide", "Usage"] }],
    });
    await expect(call).rejects.toThrow(InvalidParameterError);
    expect(await stampOf(BAR)).toBe("old");
  });

  it("stamps a directory the tree adds a file to with the tree's membership hash", async () => {
    const added = def("Fresh", "pkg/fresh.ts", 1, 1);
    const query = queryWith(treeOf({ "pkg/fresh.ts": "export class Fresh {}\n" }, [added]));
    await query.acknowledgeDocSections({ ...addr, sections: [{ docRelPath: DOC, headingPath: ["Guide", "Layout"] }] });
    const expected = directoryMembershipHash("pkg", {
      filePaths: [DOC, "pkg/fresh.ts"],
      symbols: [added],
      isDocFile: (relPath) => relPath.endsWith(".md"),
    });
    expect(await stampOf(DIR)).toBe(expected);
  });
});

describe("DocDriftQuery — review_docs over the request's working tree (bd tea-rags-mcp-6yrab)", () => {
  const FOO = "src/foo.ts";
  const OLD = ["export class Foo {", "  bar() { return 1; }", "}", ""].join("\n");
  const NEW = ["// moved down", "export class Foo {", "  bar() { return 2; }", "}", ""].join("\n");
  const BAR = encodeDocTargetKey({ kind: "symbol", relPath: FOO, symbolId: "Foo#bar" });
  const DOC = "docs/guide.md";
  const fooBar = (startLine: number, endLine: number): SymbolDefinition => ({
    symbolId: "Foo#bar",
    fqName: "Foo#bar",
    shortName: "bar",
    relPath: FOO,
    scope: [],
    symbolKind: "class",
    startLine,
    endLine,
  });
  let dir: string;
  let db: DuckDbGraphClient;
  let pool: Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
  const addr = { collection: "code_t" };

  const treeOf =
    (files: Record<string, string | null>, defs: SymbolDefinition[] = []): DocDriftQueryDeps["readDocTargetTree"] =>
    async () => ({
      changedPaths: new Set(Object.keys(files).filter((relPath) => files[relPath] !== null)),
      deletedPaths: new Set(Object.keys(files).filter((relPath) => files[relPath] === null)),
      readFile: async (relPath) => files[relPath] ?? undefined,
      definitionsOf: (relPath) => defs.filter((d) => d.relPath === relPath),
    });
  const queryWith = (readDocTargetTree?: DocDriftQueryDeps["readDocTargetTree"]) =>
    new DocDriftQuery({ pool, collectionRegistry: registry, ...(readDocTargetTree ? { readDocTargetTree } : {}) });
  const dirtyHeadings = async (query: DocDriftQuery) =>
    ((await query.reviewDocs({ ...addr, kinds: ["dirty"] })).dirty?.rows ?? []).map((r) => r.headingPath);

  it("names a drifted env variable with a file reading it, and a tree edit there neither adds nor drops it", async () => {
    const envKey = (name: string) => encodeDocTargetKey({ kind: "env", name });
    const envEdge = (name: string, start: number): DocReferenceEdgeRow => ({
      ...edge("docs/env.md", ["Env"], start, start + 5, { symbolId: null, relPath: FOO }),
      kind: "env",
      mention: name,
    });
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: "docs/env.md", contentHash: "e" },
        edges: [envEdge("POOL_SIZE", 3), envEdge("POOL_TTL", 3)],
        broken: [],
        sectionStamps: [
          stamp("docs/env.md", ["Env"], 0, envKey("POOL_SIZE"), "old"),
          stamp("docs/env.md", ["Env"], 0, envKey("POOL_TTL"), "same"),
        ],
      },
    ]);
    await db.replaceDocTargetHashes(
      [
        { targetKey: envKey("POOL_SIZE"), targetHash: "new" },
        { targetKey: envKey("POOL_TTL"), targetHash: "same" },
      ],
      [],
    );
    for (const tree of [undefined, treeOf({ [FOO]: NEW }), treeOf({ [FOO]: null })]) {
      const report = await queryWith(tree).reviewDocs({ ...addr, kinds: ["dirty", "broken"] });
      expect(report.dirty?.rows.find((row) => row.docRelPath === "docs/env.md")).toMatchObject({
        startLine: 3,
        endLine: 8,
        changedTargets: [{ kind: "env", envName: "POOL_SIZE", relPath: FOO, cause: "env variable read changed" }],
      });
      expect(report.broken?.rows.filter((row) => row.docRelPath === "docs/env.md")).toEqual([]);
    }
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "doc-drift-tree-review-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    const handleDb = Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined });
    pool = {
      acquireReader: async () => ({ graphDb: handleDb }),
      hasDatabase: () => true,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    const indexHash = symbolBodyHash(OLD, [{ startLine: 1, endLine: 3 }]);
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: DOC, contentHash: "g" },
        edges: [
          edge(DOC, ["Guide", "Usage"], 10, 20, { symbolId: "Foo#bar", relPath: FOO }),
          edge(DOC, ["Guide", "Other"], 50, 60, { symbolId: null, relPath: "src/x.ts" }),
        ],
        broken: [],
        sectionStamps: [
          // Clean in the index: stamped with the index hash.
          stamp(DOC, ["Guide", "Usage"], 0, BAR, indexHash),
          stamp(DOC, ["Guide", "Other"], 0, FILE, "old"),
        ],
      },
    ]);
    await db.replaceDocTargetHashes(
      [
        { targetKey: BAR, targetHash: indexHash },
        { targetKey: FILE, targetHash: "index-file" },
      ],
      [],
    );
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads a section whose target the tree changed as dirty, against the tree hash", async () => {
    const query = queryWith(treeOf({ [FOO]: NEW }, [fooBar(2, 4)]));
    const report = await query.reviewDocs({ ...addr, kinds: ["dirty"] });
    const usage = report.dirty?.rows.find((r) => r.headingPath.join(">") === "Guide>Usage");
    expect(usage?.changedTargets).toEqual([{ kind: "symbol", relPath: FOO, symbolId: "Foo#bar" }]);
    expect(usage?.startLine).toBe(10);
    expect(await dirtyHeadings(queryWith())).toEqual([["Guide", "Other"]]);
  });

  it("an ack made in the tree reads clean in that tree's view and dirty in the main view", async () => {
    const tree = treeOf({ [FOO]: NEW }, [fooBar(2, 4)]);
    await queryWith(tree).acknowledgeDocSections({
      ...addr,
      sections: [{ docRelPath: DOC, headingPath: ["Guide", "Usage"] }],
    });
    expect(await dirtyHeadings(queryWith(tree))).toEqual([["Guide", "Other"]]);
    expect(await dirtyHeadings(queryWith())).toContainEqual(["Guide", "Usage"]);
  });

  it("a target the tree deleted reads broken in the tree view, never dirty", async () => {
    const query = queryWith(treeOf({ [FOO]: null }));
    const report = await query.reviewDocs({ ...addr, kinds: ["dirty", "broken"] });
    expect(report.dirty?.rows.map((r) => r.headingPath)).toEqual([["Guide", "Other"]]);
    expect(report.broken?.rows).toEqual([
      {
        docRelPath: DOC,
        references: [
          {
            docRelPath: DOC,
            sectionStart: 10,
            sectionEnd: 20,
            headingPath: ["Guide", "Usage"],
            kind: "symbol",
            mention: "Foo#bar",
          },
        ],
      },
    ]);
    const main = await queryWith().reviewDocs({ ...addr, kinds: ["broken"] });
    expect(main.broken?.rows).toEqual([]);
  });

  it("a tree with no delta answers exactly what the main view answers", async () => {
    const main = await queryWith().reviewDocs(addr);
    expect(await queryWith(treeOf({})).reviewDocs(addr)).toEqual(main);
    expect(await queryWith(async () => undefined).reviewDocs(addr)).toEqual(main);
  });
});

describe("DocDriftQuery — surface and lines rows, snapshot diffs, tree ack snapshots (bd tea-rags-mcp-bwilt.2)", () => {
  const SEP = String.fromCharCode(0);
  const DOC = "docs/guide.md";
  const FOO = "src/foo.ts";
  const DIR = encodeDocTargetKey({ kind: "directory", relPath: "pkg" });
  const LIB = encodeDocTargetKey({ kind: "directory", relPath: "lib" });
  const SURF = encodeDocTargetKey({ kind: "surface", relPath: FOO, symbolId: "Foo" });
  const BAR = encodeDocTargetKey({ kind: "symbol", relPath: FOO, symbolId: "Foo#bar" });
  const LINES = encodeDocTargetKey({ kind: "lines", relPath: "src/x.ts", startLine: 3, endLine: 5 });
  const f = (name: string): string => ["f", name].join(SEP);
  const e = (file: string, fqName: string): string => ["e", file, fqName].join(SEP);
  const m = (memberKey: string, header: string): string => ["m", memberKey, header].join(SEP);
  let dir: string;
  let db: DuckDbGraphClient;
  let pool: Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
  let snapshotReads: string[][];
  const addr = { collection: "code_t" };
  const queryWith = (readDocTargetTree?: DocDriftQueryDeps["readDocTargetTree"]) =>
    new DocDriftQuery({ pool, collectionRegistry: registry, ...(readDocTargetTree ? { readDocTargetTree } : {}) });
  const dirtyOf = async (query: DocDriftQuery, heading: string) =>
    (await query.reviewDocs({ ...addr, kinds: ["dirty"] })).dirty?.rows.find(
      (row) => row.headingPath.join(">") === `Guide>${heading}`,
    );

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "doc-drift-snapshots-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    snapshotReads = [];
    const handleDb = Object.assign(Object.create(db) as DuckDbGraphClient, {
      close: async () => undefined,
      readDocTargetSnapshots: async (hashes: readonly string[]) => {
        snapshotReads.push([...hashes]);
        return db.readDocTargetSnapshots(hashes);
      },
    });
    pool = {
      acquireReader: async () => ({ graphDb: handleDb }),
      hasDatabase: () => true,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: DOC, contentHash: "g" },
        edges: [
          edge(DOC, ["Guide", "Layout"], 10, 20, { symbolId: null, relPath: "pkg" }),
          edge(DOC, ["Guide", "Types"], 30, 40, { symbolId: "Foo", relPath: FOO }),
          edge(DOC, ["Guide", "Usage"], 50, 60, { symbolId: "Foo#bar", relPath: FOO }),
          edge(DOC, ["Guide", "Anchor"], 70, 80, { symbolId: null, relPath: "src/x.ts" }),
          edge(DOC, ["Guide", "Library"], 90, 99, { symbolId: null, relPath: "lib" }),
        ],
        broken: [],
        sectionStamps: [
          stamp(DOC, ["Guide", "Layout"], 0, DIR, "d1"),
          stamp(DOC, ["Guide", "Types"], 0, SURF, "s1"),
          stamp(DOC, ["Guide", "Usage"], 0, BAR, "b1"),
          stamp(DOC, ["Guide", "Anchor"], 0, LINES, "l1"),
          stamp(DOC, ["Guide", "Library"], 0, LIB, "x1"),
        ],
      },
    ]);
    await db.replaceDocTargetHashes(
      [
        { targetKey: DIR, targetHash: "d2" },
        { targetKey: SURF, targetHash: "s2" },
        { targetKey: BAR, targetHash: "b2" },
        { targetKey: LINES, targetHash: "l2" },
        { targetKey: LIB, targetHash: "x2" },
      ],
      [],
    );
    await db.writeDocTargetSnapshots([
      { hash: "d1", lines: [f("a.ts")] },
      { hash: "d2", lines: [f("a.ts"), f("b.ts")] },
      { hash: "s1", lines: [m("#bar", "bar(): number")] },
      { hash: "s2", lines: [m("#bar", "bar(): string")] },
      // A symbol and a lines hash never get a snapshot in production; stored here to prove they are not diffed.
      { hash: "b1", lines: [f("never")] },
      { hash: "b2", lines: [f("shown")] },
      { hash: "l1", lines: [f("never")] },
      { hash: "l2", lines: [f("shown")] },
    ]);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("a directory row carries the membership diff of its stamped and current snapshots", async () => {
    expect(await dirtyOf(queryWith(), "Layout")).toEqual({
      docRelPath: DOC,
      headingPath: ["Guide", "Layout"],
      ordinal: 0,
      startLine: 10,
      endLine: 20,
      changedTargets: [
        {
          kind: "directory",
          relPath: "pkg",
          cause: "directory membership changed",
          diff: { added: ["b.ts"], removed: [], changed: [] },
        },
      ],
    });
  });

  it("a surface row is placed by its symbol edge, says the member surface changed, and carries the diff", async () => {
    expect(await dirtyOf(queryWith(), "Types")).toEqual({
      docRelPath: DOC,
      headingPath: ["Guide", "Types"],
      ordinal: 0,
      startLine: 30,
      endLine: 40,
      changedTargets: [
        {
          kind: "surface",
          relPath: FOO,
          symbolId: "Foo",
          cause: "member surface changed",
          diff: { added: [], removed: [], changed: ["bar(): number → bar(): string"] },
        },
      ],
    });
  });

  it("a lines row is placed by the link edge to its file and keeps its anchored range, with no diff", async () => {
    expect(await dirtyOf(queryWith(), "Anchor")).toEqual({
      docRelPath: DOC,
      headingPath: ["Guide", "Anchor"],
      ordinal: 0,
      startLine: 70,
      endLine: 80,
      changedTargets: [{ kind: "lines", relPath: "src/x.ts", startLine: 3, endLine: 5 }],
    });
  });

  it("a symbol row never carries a diff, even when snapshots exist under its hashes", async () => {
    const usage = await dirtyOf(queryWith(), "Usage");
    expect(usage?.changedTargets).toEqual([{ kind: "symbol", relPath: FOO, symbolId: "Foo#bar" }]);
    expect(usage?.startLine).toBe(50);
  });

  it("a directory without stored snapshots keeps today's shape, no diff key at all", async () => {
    const library = await dirtyOf(queryWith(), "Library");
    expect(library?.changedTargets).toEqual([
      { kind: "directory", relPath: "lib", cause: "directory membership changed" },
    ]);
    expect(JSON.stringify(library)).not.toContain("diff");
  });

  it("fetches the snapshots of the returned page's directory and surface hashes only", async () => {
    const page = await queryWith().reviewDocs({ ...addr, kinds: ["dirty"], limit: 1 });
    expect(page.dirty?.rows.map((row) => row.headingPath)).toEqual([["Guide", "Layout"]]);
    expect(snapshotReads.flat().sort()).toEqual(["d1", "d2"]);
  });

  it("a tree ack writes the tree hash's snapshot with its stamp, and the next index change shows a diff", async () => {
    const fresh: SymbolDefinition = {
      symbolId: "Fresh",
      fqName: "Fresh",
      shortName: "Fresh",
      relPath: "pkg/fresh.ts",
      scope: [],
      symbolKind: "class",
      startLine: 1,
      endLine: 1,
    };
    const tree: DocDriftQueryDeps["readDocTargetTree"] = async () => ({
      changedPaths: new Set(["pkg/fresh.ts"]),
      deletedPaths: new Set<string>(),
      readFile: async (relPath) => (relPath === "pkg/fresh.ts" ? "export class Fresh {}\n" : undefined),
      definitionsOf: (relPath) => (relPath === "pkg/fresh.ts" ? [fresh] : []),
    });
    await queryWith(tree).acknowledgeDocSections({
      ...addr,
      sections: [{ docRelPath: DOC, headingPath: ["Guide", "Layout"], ordinal: 0 }],
    });
    const acked = (await db.storedDocSectionStamps([DOC])).find((s) => s.targetKey === DIR)?.stampedHash ?? "";
    const treeLines = [e("fresh.ts", "Fresh"), f("fresh.ts")];
    expect(await db.readDocTargetSnapshots([acked])).toEqual([{ hash: acked, lines: treeLines }]);

    // The index then moves the directory on: the section reads dirty against the acked tree snapshot.
    await db.writeDocTargetSnapshots([{ hash: "d3", lines: [...treeLines, f("later.ts")] }]);
    await db.replaceDocTargetHashes([{ targetKey: DIR, targetHash: "d3" }], []);
    const layout = await dirtyOf(queryWith(), "Layout");
    expect(layout?.changedTargets[0]?.diff).toEqual({ added: ["later.ts"], removed: [], changed: [] });
  });

  it("an ack with no tree writes the stamp and leaves the snapshot table as it was", async () => {
    await queryWith().acknowledgeDocSections({
      ...addr,
      sections: [{ docRelPath: DOC, headingPath: ["Guide", "Layout"], ordinal: 0 }],
    });
    expect((await db.storedDocSectionStamps([DOC])).find((s) => s.targetKey === DIR)?.stampedHash).toBe("d2");
    expect(await db.listDocTargetSnapshotHashes()).toEqual(["b1", "b2", "d1", "d2", "l1", "l2", "s1", "s2"]);
  });

  it("a tree with no delta answers byte-identically to the main view, diffs included", async () => {
    const main = await queryWith().reviewDocs(addr);
    const empty: DocDriftQueryDeps["readDocTargetTree"] = async () => ({
      changedPaths: new Set<string>(),
      deletedPaths: new Set<string>(),
      readFile: async () => undefined,
      definitionsOf: () => [],
    });
    expect(JSON.stringify(await queryWith(empty).reviewDocs(addr))).toBe(JSON.stringify(main));
  });
});

describe("DocDriftQuery — an omitted ordinal on a shared heading is refused (bd tea-rags-mcp-lku7o)", () => {
  // Two stamped "Guide > Invariants" sections (ordinals 0 and 1) and one unique "Guide > Other".
  const DOC = "docs/invariants.md";
  const SHARED = ["Guide", "Invariants"];
  let dir: string;
  let db: DuckDbGraphClient;
  let pool: Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
  const addr = { collection: "code_t" };
  const stampsOf = async () =>
    (await db.storedDocSectionStamps([DOC]))
      .map((s) => `${s.headingPath.join("/")}#${s.sectionOrdinal}=${s.stampedHash}`)
      .sort();
  const queryWith = (readDocTargetTree?: DocDriftQueryDeps["readDocTargetTree"]) =>
    new DocDriftQuery({ pool, collectionRegistry: registry, readDocTargetTree });
  const untouched = ["Guide/Invariants#0=old", "Guide/Invariants#1=old", "Guide/Other#0=old"];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "doc-drift-ambiguous-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    const handleDb = Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined });
    pool = {
      acquireReader: async () => ({ graphDb: handleDb }),
      hasDatabase: () => true,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: DOC, contentHash: "i" },
        edges: [
          edge(DOC, SHARED, 10, 20, { symbolId: "Foo#bar", relPath: "src/foo.ts" }),
          edge(DOC, SHARED, 40, 55, { symbolId: "Foo#bar", relPath: "src/foo.ts" }),
          edge(DOC, ["Guide", "Other"], 60, 70, { symbolId: null, relPath: "src/x.ts" }),
        ],
        broken: [],
        sectionStamps: [
          stamp(DOC, SHARED, 0, SYM, "old"),
          stamp(DOC, SHARED, 1, SYM, "old"),
          stamp(DOC, ["Guide", "Other"], 0, FILE, "old"),
        ],
      },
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

  it("refuses a shared heading without ordinal, stamps nothing, and lists every candidate with its lines", async () => {
    const call = queryWith().acknowledgeDocSections({ ...addr, sections: [{ docRelPath: DOC, headingPath: SHARED }] });
    const error = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AmbiguousDocSectionsError);
    expect((error as AmbiguousDocSectionsError).ambiguous).toEqual([
      {
        docRelPath: DOC,
        headingPath: SHARED,
        candidates: [
          { ordinal: 0, startLine: 10, endLine: 20 },
          { ordinal: 1, startLine: 40, endLine: 55 },
        ],
      },
    ]);
    expect((error as Error).message).toMatch(
      /Guide > Invariants.*ordinal 0 \(lines 10-20\).*ordinal 1 \(lines 40-55\)/u,
    );
    expect(await stampsOf()).toEqual(untouched);
  });

  it("acknowledges a unique heading without ordinal, as before", async () => {
    const result = await queryWith().acknowledgeDocSections({
      ...addr,
      sections: [{ docRelPath: DOC, headingPath: ["Guide", "Other"] }],
    });
    expect(result).toEqual({ sections: 1, stamps: 1 });
    expect(await stampsOf()).toEqual(["Guide/Invariants#0=old", "Guide/Invariants#1=old", "Guide/Other#0=new-file"]);
  });

  it("acknowledges only the named ordinal of a shared heading", async () => {
    const result = await queryWith().acknowledgeDocSections({
      ...addr,
      sections: [{ docRelPath: DOC, headingPath: SHARED, ordinal: 1 }],
    });
    expect(result).toEqual({ sections: 1, stamps: 1 });
    expect(await stampsOf()).toEqual(["Guide/Invariants#0=old", "Guide/Invariants#1=new-sym", "Guide/Other#0=old"]);
  });

  it("refuses the whole call when one locator is ambiguous and another is fine", async () => {
    const call = queryWith().acknowledgeDocSections({
      ...addr,
      sections: [
        { docRelPath: DOC, headingPath: ["Guide", "Other"] },
        { docRelPath: DOC, headingPath: SHARED },
      ],
    });
    const error = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AmbiguousDocSectionsError);
    expect((error as AmbiguousDocSectionsError).ambiguous.map((a) => a.headingPath)).toEqual([SHARED]);
    expect(await stampsOf()).toEqual(untouched);
  });

  it("refuses an ambiguous locator on the tree ack path too, writing no stamp and no snapshot", async () => {
    let treeRead = false;
    const query = queryWith(async () => {
      treeRead = true;
      return {
        changedPaths: new Set(["src/x.ts"]),
        deletedPaths: new Set<string>(),
        readFile: async () => "changed\n",
        definitionsOf: () => [],
      };
    });
    const call = query.acknowledgeDocSections({
      ...addr,
      sections: [
        { docRelPath: DOC, headingPath: ["Guide", "Other"] },
        { docRelPath: DOC, headingPath: SHARED },
      ],
    });
    expect(await call.catch((e: unknown) => e)).toBeInstanceOf(AmbiguousDocSectionsError);
    expect(treeRead).toBe(false);
    expect(await stampsOf()).toEqual(untouched);
    expect(await db.listDocTargetSnapshotHashes()).toEqual([]);
  });
});

describe("DocDriftQuery — review_docs over a tree that edited the doc (bd tea-rags-mcp-jlt9n)", () => {
  const DOC = "docs/guide.md";
  // Long enough that the chunker keeps each heading its own section at this chunk size.
  const PAD =
    " The guide keeps this paragraph long enough that the chunker treats it as its own section rather than folding it into a neighbour.";
  const INDEXED = [
    "# Guide",
    "",
    "## Usage",
    "",
    `Call \`Foo#bar\` to start.${PAD}`,
    "",
    "## Other",
    "",
    `See [x](../src/x.ts) for the rest.${PAD}`,
    "",
    "## Broken",
    "",
    `Read \`Gone#call\` first.${PAD}`,
    "",
  ].join("\n");
  const splitter = new MarkdownDocSectionSplitter({ maxChunkSize: 250 });
  let dir: string;
  let db: DuckDbGraphClient;
  let pool: Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
  const addr = { collection: "code_t" };

  const treeOf =
    (files: Record<string, string | null>): DocDriftQueryDeps["readDocTargetTree"] =>
    async () => ({
      changedPaths: new Set(Object.keys(files).filter((relPath) => files[relPath] !== null)),
      deletedPaths: new Set(Object.keys(files).filter((relPath) => files[relPath] === null)),
      readFile: async (relPath) => files[relPath] ?? undefined,
      definitionsOf: () => [],
    });
  const queryWith = (readDocTargetTree?: DocDriftQueryDeps["readDocTargetTree"]) =>
    new DocDriftQuery({
      pool,
      collectionRegistry: registry,
      docSectionSplitter: splitter,
      ...(readDocTargetTree ? { readDocTargetTree } : {}),
    });
  const edited = (from: string, to: string): string => INDEXED.replace(from, to);
  const headingsOf = (rows: readonly { headingPath: string[] }[] | undefined) =>
    (rows ?? []).map((r) => r.headingPath.join(">"));

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "doc-drift-tree-edit-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    const handleDb = Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined });
    pool = {
      acquireReader: async () => ({ graphDb: handleDb }),
      hasDatabase: () => true,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    // The stamps carry the section text hashes the index extraction computes.
    const sections = await splitter.split(DOC, INDEXED);
    const targets = docSectionTargets(
      sections.map((section) => ({ section, edges: [] })),
      () => false,
    );
    const textHashOf = (heading: string) =>
      targets.find((t) => t.headingPath.join(">") === heading)?.sectionTextHash ?? "missing";
    const dirtyStamp = (heading: string, key: string): DocSectionTargetStamp => ({
      docRelPath: DOC,
      headingPath: heading.split(">"),
      sectionOrdinal: 0,
      sectionTextHash: textHashOf(heading),
      targetKey: key,
      stampedHash: "old",
    });
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: DOC, contentHash: fileContentHash(INDEXED) },
        edges: [
          edge(DOC, ["Guide", "Usage"], 3, 6, { symbolId: "Foo#bar", relPath: "src/foo.ts" }),
          edge(DOC, ["Guide", "Other"], 7, 10, { symbolId: null, relPath: "src/x.ts" }),
        ],
        broken: [
          {
            docRelPath: DOC,
            sectionStart: 11,
            sectionEnd: 14,
            headingPath: ["Guide", "Broken"],
            kind: "symbol",
            mention: "Gone#call",
          },
        ],
        sectionStamps: [dirtyStamp("Guide>Usage", SYM), dirtyStamp("Guide>Other", FILE)],
      },
    ]);
    await db.replaceDocTargetHashes(
      [
        { targetKey: SYM, targetHash: "new" },
        { targetKey: FILE, targetHash: "index-file" },
      ],
      [],
    );
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("the index view lists both dirty sections and the broken mention", async () => {
    const report = await queryWith().reviewDocs({ ...addr, kinds: ["dirty", "broken"] });
    expect(headingsOf(report.dirty?.rows)).toEqual(["Guide>Usage", "Guide>Other"]);
    expect(report.broken?.total).toBe(1);
  });

  it("an edited dirty section is pending, not dirty; an unedited one in the same doc stays dirty", async () => {
    const tree = treeOf({ [DOC]: edited("to start.", "to start, then `Foo#baz`.") });
    const report = await queryWith(tree).reviewDocs({ ...addr, kinds: ["dirty"] });
    expect(headingsOf(report.dirty?.rows)).toEqual(["Guide>Other"]);
    expect(report.dirty?.total).toBe(1);
    expect(report.dirty?.pendingEdited).toBe(1);
  });

  it("a heading the tree renamed takes its old section out of the dirty list", async () => {
    const tree = treeOf({ [DOC]: edited("## Usage", "## Getting started") });
    const report = await queryWith(tree).reviewDocs({ ...addr, kinds: ["dirty"] });
    expect(headingsOf(report.dirty?.rows)).toEqual(["Guide>Other"]);
    expect(report.dirty?.pendingEdited).toBe(1);
  });

  it("a broken mention the tree fixed is not listed as broken", async () => {
    const tree = treeOf({ [DOC]: edited("`Gone#call`", "`Foo#bar`") });
    const report = await queryWith(tree).reviewDocs({ ...addr, kinds: ["broken"] });
    expect(report.broken?.rows).toEqual([]);
    expect(report.broken?.total).toBe(0);
    expect(report.broken?.pendingEdited).toBe(1);
  });

  it("a broken mention the tree's edit kept stays broken", async () => {
    const tree = treeOf({ [DOC]: edited("first.", "before anything else.") });
    const report = await queryWith(tree).reviewDocs({ ...addr, kinds: ["broken"] });
    expect(report.broken?.total).toBe(1);
    expect(report.broken?.pendingEdited).toBeUndefined();
  });

  it("a doc the tree deleted lists none of its sections", async () => {
    const report = await queryWith(treeOf({ [DOC]: null })).reviewDocs({ ...addr, kinds: ["dirty", "broken"] });
    expect(report.dirty?.rows).toEqual([]);
    expect(report.dirty?.pendingEdited).toBe(2);
    expect(report.broken?.rows).toEqual([]);
    expect(report.broken?.pendingEdited).toBe(1);
  });

  it("a tree that leaves the doc as indexed answers what it answered before (no pendingEdited)", async () => {
    const before = new DocDriftQuery({
      pool,
      collectionRegistry: registry,
      readDocTargetTree: treeOf({ [DOC]: INDEXED, "src/other.ts": "x" }),
    });
    const after = queryWith(treeOf({ [DOC]: INDEXED, "src/other.ts": "x" }));
    expect(JSON.stringify(await after.reviewDocs(addr))).toBe(JSON.stringify(await before.reviewDocs(addr)));
  });

  it("no tree delta answers byte-identically to the query without a splitter", async () => {
    const plain = new DocDriftQuery({ pool, collectionRegistry: registry });
    const expected = JSON.stringify(await plain.reviewDocs(addr));
    expect(JSON.stringify(await queryWith().reviewDocs(addr))).toBe(expected);
    expect(JSON.stringify(await queryWith(treeOf({})).reviewDocs(addr))).toBe(expected);
    expect(JSON.stringify(await queryWith(async () => undefined).reviewDocs(addr))).toBe(expected);
    // A measured tree that reads the doc as indexed (the overlay serves untouched files from the checkout).
    const untouched: DocDriftQueryDeps["readDocTargetTree"] = async () => ({
      changedPaths: new Set(),
      deletedPaths: new Set(),
      readFile: async (relPath) => (relPath === DOC ? INDEXED : undefined),
      definitionsOf: () => [],
    });
    expect(JSON.stringify(await queryWith(untouched).reviewDocs(addr))).toBe(expected);
  });

  it("a doc a docs child admits is read from the tree even when this collection's delta is empty", async () => {
    // The overlay routes the delta per collection: the edited doc is no changed path of the main one.
    const routedAway: DocDriftQueryDeps["readDocTargetTree"] = async () => ({
      changedPaths: new Set(),
      deletedPaths: new Set(),
      readFile: async (relPath) => (relPath === DOC ? edited("to start.", "to start, then `Foo#baz`.") : undefined),
      definitionsOf: () => [],
    });
    const report = await queryWith(routedAway).reviewDocs({ ...addr, kinds: ["dirty", "broken"] });
    expect(headingsOf(report.dirty?.rows)).toEqual(["Guide>Other"]);
    expect(report.dirty?.pendingEdited).toBe(1);
    expect(report.broken?.total).toBe(1);
    expect(report.broken?.pendingEdited).toBeUndefined();
  });
});
