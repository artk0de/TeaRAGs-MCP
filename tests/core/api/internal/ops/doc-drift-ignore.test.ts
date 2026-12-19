/**
 * Project-declared doc drift ignore (docDrift.ignore): `review_docs` leaves an
 * ignored doc out of every kind and its totals — `includeArchive` included —
 * with paging computed over the filtered set, read against a real migrated
 * codegraph database.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../src/core/adapters/duckdb/client.js";
import type { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { DocDriftQuery } from "../../../../../src/core/api/internal/ops/doc-drift-ops.js";
import type {
  DocReferenceEdgeRow,
  DocReferenceFileWrite,
} from "../../../../../src/core/contracts/types/codegraph-storage.js";
import type { CollectionScope } from "../../../../../src/core/contracts/types/collection-route.js";
import type { RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";
import { DATABASE_MIGRATIONS } from "../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { encodeDocTargetKey } from "../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const SYM = encodeDocTargetKey({ kind: "symbol", relPath: "src/foo.ts", symbolId: "Foo#bar" });
const LIVE = "docs/guide.md";
const RESEARCH = "docs/researches/r1.md";
const RESEARCH_2 = "docs/researches/r2.md";
const KEPT_RESEARCH = "docs/researches/keep/r3.md";
const PLAN = "docs/superpowers/plans/2026-01-01-old.md";

const registry: RegistryLookup = {
  findByName: () => null,
  findByPath: () => null,
  list: () => [],
  get: () => null,
};

const edge = (doc: string): DocReferenceEdgeRow => ({
  docRelPath: doc,
  sectionStart: 1,
  sectionEnd: 9,
  headingPath: ["H"],
  kind: "symbol",
  mention: "Foo#bar",
  targetSymbolId: "Foo#bar",
  targetRelPath: "src/foo.ts",
  resolution: "exact",
});

/** One doc with a dirty section and one broken reference. */
const driftingDoc = (doc: string): DocReferenceFileWrite => ({
  file: { relPath: doc, contentHash: doc },
  edges: [edge(doc)],
  broken: [{ docRelPath: doc, sectionStart: 1, sectionEnd: 9, headingPath: ["H"], kind: "link", mention: "gone.ts" }],
  sectionStamps: [
    {
      docRelPath: doc,
      headingPath: ["H"],
      sectionOrdinal: 0,
      sectionTextHash: `${doc}:h`,
      targetKey: SYM,
      stampedHash: "old",
    },
  ],
});

describe("DocDriftQuery — project docDrift.ignore", () => {
  let dir: string;
  let db: DuckDbGraphClient;
  let pool: Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
  const addr = { collection: "code_t" };
  const asked: string[] = [];

  const queryIgnoring = (scopes: readonly CollectionScope[]): DocDriftQuery =>
    new DocDriftQuery({
      pool,
      collectionRegistry: registry,
      docDriftIgnoreLookup: (collectionName) => {
        asked.push(collectionName);
        return scopes;
      },
    });

  // config.yml globs plus a collection route that keeps one research subtree.
  const SCOPES: CollectionScope[] = [
    { include: ["docs/researches/**"], exclude: ["docs/researches/keep/**"] },
    { include: ["docs/unlinked-ignored/**"], exclude: [] },
  ];

  beforeEach(async () => {
    asked.length = 0;
    dir = mkdtempSync(join(tmpdir(), "doc-drift-ignore-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    const handleDb = Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined });
    pool = {
      acquireReader: async () => ({ graphDb: handleDb }),
      hasDatabase: () => true,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    await db.replaceDocReferenceFiles([
      driftingDoc(LIVE),
      driftingDoc(RESEARCH),
      driftingDoc(RESEARCH_2),
      driftingDoc(KEPT_RESEARCH),
      driftingDoc(PLAN),
      { file: { relPath: "docs/loose.md", contentHash: "l" }, edges: [], broken: [] },
      { file: { relPath: "docs/unlinked-ignored/x.md", contentHash: "u" }, edges: [], broken: [] },
    ]);
    await db.replaceDocTargetHashes([{ targetKey: SYM, targetHash: "new-sym" }], []);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("behaves exactly as before when the project declares no ignore", async () => {
    const report = await queryIgnoring([]).reviewDocs(addr);
    expect(report.dirty?.rows.map((r) => r.docRelPath)).toEqual([LIVE, KEPT_RESEARCH, RESEARCH, RESEARCH_2].sort());
    expect(report.broken?.total).toBe(4);
    expect(report.unlinked?.rows.map((r) => r.docRelPath)).toEqual(["docs/loose.md", "docs/unlinked-ignored/x.md"]);
  });

  it("asks the lookup for the addressed collection", async () => {
    await queryIgnoring(SCOPES).reviewDocs(addr);
    expect(asked).toEqual(["code_t"]);
  });

  it("leaves ignored docs out of dirty, broken and unlinked rows and their totals", async () => {
    const report = await queryIgnoring(SCOPES).reviewDocs(addr);
    expect(report.dirty?.rows.map((r) => r.docRelPath)).toEqual([LIVE, KEPT_RESEARCH]);
    expect(report.dirty?.total).toBe(2);
    expect(report.broken?.rows.map((r) => r.docRelPath)).toEqual([LIVE, KEPT_RESEARCH]);
    expect(report.broken?.total).toBe(2);
    expect(report.unlinked?.rows).toEqual([{ docRelPath: "docs/loose.md" }]);
    expect(report.unlinked?.total).toBe(1);
  });

  it("includeArchive brings the archive back but never an ignored doc", async () => {
    const report = await queryIgnoring(SCOPES).reviewDocs({ ...addr, includeArchive: true });
    expect(report.dirty?.rows.map((r) => r.docRelPath)).toEqual([LIVE, KEPT_RESEARCH, PLAN]);
    expect(report.broken?.total).toBe(3);
    expect(report.unlinked?.total).toBe(1);
  });

  it("pages over the filtered set: nextOffset and truncated count ignored docs out", async () => {
    const query = queryIgnoring(SCOPES);
    const first = await query.reviewDocs({ ...addr, kinds: ["dirty", "broken"], limit: 1 });
    expect(first.dirty).toMatchObject({ total: 2, truncated: true, nextOffset: 1 });
    expect(first.broken).toMatchObject({ total: 2, truncated: true, nextOffset: 1 });
    const second = await query.reviewDocs({ ...addr, kinds: ["dirty", "broken"], limit: 1, offset: 1 });
    expect(second.dirty?.rows.map((r) => r.docRelPath)).toEqual([KEPT_RESEARCH]);
    expect(second.dirty).toMatchObject({ total: 2, truncated: false });
    expect(second.dirty).not.toHaveProperty("nextOffset");
    expect(second.broken?.rows.map((r) => r.docRelPath)).toEqual([KEPT_RESEARCH]);
    expect(second.broken).toMatchObject({ total: 2, truncated: false });
  });
});
