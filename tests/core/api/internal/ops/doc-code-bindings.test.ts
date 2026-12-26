/**
 * Declared code bindings end to end (bd tea-rags-mcp-ltqx3.7): the index hook
 * over the production splitter and a real migrated graph, read by
 * `review_docs` and cleared by `acknowledge_doc_sections`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../src/core/adapters/duckdb/client.js";
import type { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { DocDriftQuery } from "../../../../../src/core/api/internal/ops/doc-drift-ops.js";
import { MarkdownDocSectionSplitter } from "../../../../../src/core/api/internal/ops/markdown-doc-section-splitter.js";
import type { SymbolDefinition } from "../../../../../src/core/contracts/types/codegraph.js";
import type { DocCommit, DocHistory } from "../../../../../src/core/contracts/types/doc-history.js";
import type { RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";
import { DATABASE_MIGRATIONS } from "../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { DocReferenceBuilder } from "../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { fileContentHash } from "../../../../../src/core/primitives/ids/index.js";

const PAGE = "website/docs/presets.md";
const PROSE = "Reader-facing prose that is long enough to be kept as a section of its own by the chunker.";
const page = (frontmatter: string): string =>
  `---\ntitle: P\n${frontmatter}---\n\n# Presets\n\n${PROSE} Built on \`Reranker\`.\n\n## Hotspots\n\n${PROSE}\n`;

const RERANKER: SymbolDefinition = {
  relPath: "src/reranker.ts",
  symbolId: "Reranker",
  fqName: "Reranker",
  shortName: "Reranker",
  scope: [],
  symbolKind: "class",
  startLine: 1,
  endLine: 1,
};

const registry: RegistryLookup = {
  findByName: () => null,
  findByPath: () => null,
  list: () => [],
  get: () => null,
};

describe("doc code bindings", () => {
  let dir: string;
  let db: DuckDbGraphClient;
  let files: Map<string, string>;
  let history: DocHistory | undefined;
  let query: DocDriftQuery;
  const addr = { collection: "code_t" };

  const index = async (): Promise<void> => {
    const graphDb = Object.assign(Object.create(db) as DuckDbGraphClient, { listAllSymbols: async () => [RERANKER] });
    await new DocReferenceBuilder({
      splitter: new MarkdownDocSectionSplitter({ maxChunkSize: 2500 }),
      readProjectFile: (_root, relPath) => files.get(relPath),
      history: async () => history,
    }).onCollectionComplete({
      projectRoot: "/repo",
      graphDb,
      fileContentHashes: new Map([...files].map(([path, text]) => [path, fileContentHash(text)])),
      fileContentHashesComplete: true,
    });
  };
  const dirty = async () =>
    ((await query.reviewDocs({ ...addr, kinds: ["dirty"] })).dirty?.rows ?? []).map((row) => ({
      headingPath: row.headingPath,
      changed: row.changedTargets.map((t) => `${t.kind}:${t.relPath}`).sort(),
    }));
  const unlinked = async () => (await query.reviewDocs({ ...addr, kinds: ["unlinked"] })).unlinked;

  /** `review_docs` as a working tree sees it: `changed` texts, `deleted` paths, the rest as indexed. */
  const overTree = (changed: Record<string, string>, deleted: string[] = []): DocDriftQuery =>
    new DocDriftQuery({
      pool: {
        acquireReader: async () => ({
          graphDb: Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined }),
        }),
        hasDatabase: () => true,
      } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">,
      collectionRegistry: registry,
      docSectionSplitter: new MarkdownDocSectionSplitter({ maxChunkSize: 2500 }),
      readDocTargetTree: async () => ({
        changedPaths: new Set(Object.keys(changed)),
        deletedPaths: new Set(deleted),
        readFile: async (path: string) => changed[path] ?? files.get(path),
        definitionsOf: () => [],
      }),
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "doc-code-bindings-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    const graphDb = Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined });
    const pool = { acquireReader: async () => ({ graphDb }), hasDatabase: () => true } as unknown as Pick<
      GraphDbClientPool,
      "acquireReader" | "hasDatabase"
    >;
    query = new DocDriftQuery({ pool, collectionRegistry: registry });
    history = undefined;
    files = new Map([
      ["src/reranker.ts", "export class Reranker {}"],
      ["src/presets/hot.ts", "weight = 1"],
      ["src/presets/deep/cold.ts", "weight = 2"],
    ]);
  });
  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("dirties the page on a content change below dir/** and not on code its text mentions", async () => {
    files.set(PAGE, page("covers: src/presets/**\n"));
    await index();
    expect(await dirty()).toEqual([]);

    files.set("src/reranker.ts", "export class Reranker { a = 1 }");
    await index();
    expect(await dirty()).toEqual([]);

    files.set("src/presets/deep/cold.ts", "weight = 3");
    await index();
    expect(await dirty()).toEqual([{ headingPath: ["@covers"], changed: ["file:src/presets/deep/cold.ts"] }]);

    await query.acknowledgeDocSections({ ...addr, sections: [{ docRelPath: PAGE, headingPath: ["@covers"] }] });
    expect(await dirty()).toEqual([]);
  });

  it("tracks a file added below dir/** after the page was written", async () => {
    files.set(PAGE, page("covers: src/presets/**\n"));
    await index();
    files.set("src/presets/deep/new.ts", "weight = 4");
    await index();
    expect(await dirty()).toEqual([{ headingPath: ["@covers"], changed: ["directory:src/presets/deep"] }]);
    await query.acknowledgeDocSections({ ...addr, sections: [{ docRelPath: PAGE, headingPath: ["@covers"] }] });

    files.set("src/presets/deep/new.ts", "weight = 5");
    await index();
    expect(await dirty()).toEqual([{ headingPath: ["@covers"], changed: ["file:src/presets/deep/new.ts"] }]);
  });

  it("a section binding dirties its section and leaves the rest of the page on inference", async () => {
    files.set(PAGE, page("sections:\n  Hotspots: src/presets/hot.ts\n"));
    await index();
    files.set("src/presets/hot.ts", "weight = 9");
    files.set("src/reranker.ts", "export class Reranker { a = 1 }");
    await index();
    const rows = await dirty();
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual({ headingPath: ["@covers", "Hotspots"], changed: ["file:src/presets/hot.ts"] });
    expect(rows.flatMap((r) => r.changed)).toContain("surface:src/reranker.ts");
  });

  it("dates a new binding by the prose, so code that moved since is dirty at once", async () => {
    const commit = (sha: string, time: number): DocCommit => ({ sha, time });
    files.set(PAGE, page("covers: src/presets/hot.ts\n"));
    history = {
      lastCommitByPath: async () => new Map([["src/presets/hot.ts", commit("code", 200)]]),
      lastMembershipChangeByDirectory: async () => new Map(),
      // The frontmatter was just edited, the prose is older than the code.
      blameLines: async () => (files.get(PAGE) ?? "").split("\n").map((_l, at) => commit("doc", at < 4 ? 900 : 100)),
    };
    await index();
    expect(await dirty()).toEqual([{ headingPath: ["@covers"], changed: ["file:src/presets/hot.ts"] }]);
  });

  it("dates a target added to an existing binding too, and keeps the acknowledged ones", async () => {
    files.set(PAGE, page("covers: [src/presets/hot.ts]\n"));
    await index();
    files.set(PAGE, page("covers: [src/presets/hot.ts, src/presets/deep/cold.ts]\n"));
    history = {
      lastCommitByPath: async () =>
        new Map([
          ["src/presets/hot.ts", { sha: "a", time: 200 }],
          ["src/presets/deep/cold.ts", { sha: "b", time: 200 }],
        ]),
      lastMembershipChangeByDirectory: async () => new Map(),
      blameLines: async () => (files.get(PAGE) ?? "").split("\n").map(() => ({ sha: "doc", time: 100 })),
    };
    await index();
    expect(await dirty()).toEqual([{ headingPath: ["@covers"], changed: ["file:src/presets/deep/cold.ts"] }]);
  });

  it("lists a page with no code as unlinked until it declares covers: []", async () => {
    const plain = (frontmatter: string): string => `---\ntitle: P\n${frontmatter}---\n\n# Origin\n\n${PROSE}\n`;
    files.set("website/docs/a.md", plain(""));
    files.set("website/docs/origin.md", plain("covers: []\n"));
    files.set("website/docs/z.md", plain(""));
    await index();
    expect(await unlinked()).toMatchObject({
      rows: [{ docRelPath: "website/docs/a.md" }, { docRelPath: "website/docs/z.md" }],
      total: 2,
    });
    const paged = await query.reviewDocs({ ...addr, kinds: ["unlinked"], limit: 1, offset: 1 });
    expect(paged.unlinked).toMatchObject({ rows: [{ docRelPath: "website/docs/z.md" }], total: 2 });
  });

  it("keeps a still-broken declaration listed after the tree edits the page", async () => {
    files.set(PAGE, page("covers: src/gone.ts\n"));
    await index();
    const edited = page("covers: src/gone.ts\n").replace("# Presets", "# Presets, edited");
    const treeQuery = overTree({ [PAGE]: edited });
    const report = await treeQuery.reviewDocs({ ...addr, kinds: ["broken"] });
    expect(report.broken?.rows[0]?.references.map((r) => r.mention)).toEqual(["src/gone.ts"]);
  });

  it("reads a file the tree deleted below dir/** as a membership change, not a broken declaration", async () => {
    files.set(PAGE, page("covers: src/presets/**\n"));
    for (const relPath of files.keys()) {
      if (relPath !== PAGE) {
        await db.upsertFile({ relPath, language: "typescript" }, { fileEdges: [], methodEdges: [] });
      }
    }
    await index();
    const report = await overTree({}, ["src/presets/hot.ts"]).reviewDocs({ ...addr, kinds: ["dirty", "broken"] });
    expect(report.broken?.rows).toEqual([]);
    expect(report.dirty?.rows[0]?.changedTargets.map((t) => `${t.kind}:${t.relPath}`)).toEqual([
      "directory:src/presets",
    ]);
  });
});
