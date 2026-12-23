/**
 * Env variable names as doc-reference targets over a real migrated DuckDB
 * graph (bd tea-rags-mcp-rgogz): the verdict of a documented name, its drift
 * against the reads' expressions, and what re-judges a doc nobody edited.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { MarkdownDocSectionSplitter } from "../../../../../../src/core/api/internal/ops/markdown-doc-section-splitter.js";
import type { EnvVariableReadFact, SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import {
  countUndocumentedEnvVariables,
  DocReferenceBuilder,
  readUndocumentedEnvVariables,
  type DocReferenceBuilderDeps,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const CONFIG = "src/config.ts";
const POOL = "src/pool.ts";
const GUIDE = "docs/guide.md";
const OTHER = "docs/other.md";

const constant = (symbolId: string, relPath: string): SymbolDefinition => ({
  relPath,
  symbolId,
  fqName: symbolId,
  shortName: symbolId,
  scope: [],
  startLine: 1,
  endLine: 2,
});
const read = (name: string, expression = `process.env.${name}`, isAlias = false): EnvVariableReadFact => ({
  name,
  isAlias,
  line: 3,
  expression,
});

describe("DocReferenceBuilder env variables (bd tea-rags-mcp-rgogz)", () => {
  let dir: string;
  let db: DuckDbGraphClient;
  let docs: Record<string, string>;
  let accounted: Set<string>;
  let samples: Record<string, string>;
  let gitFails: boolean;
  const asked: string[][] = [];
  const history = vi.fn(async () => undefined);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-env-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    await db.upsertSymbolsBulk([
      { relPath: CONFIG, definitions: [constant("POOL_LIMIT", CONFIG)] },
      { relPath: POOL, definitions: [constant("openPool", POOL)] },
    ]);
    for (const relPath of [CONFIG, POOL]) {
      await db.upsertFile({ relPath, language: "typescript" }, { fileEdges: [], methodEdges: [] });
    }
    docs = { [GUIDE]: "# Guide\n\n`POOL_SIZE`, `POOL_GONE` and `POOL_LIMIT`.\n", [OTHER]: "# Other\n\nPlain.\n" };
    accounted = new Set();
    samples = {};
    gitFails = false;
    asked.length = 0;
    history.mockClear();
    await db.replaceEnvVariableReadsBulk([
      { relPath: CONFIG, rows: [read("POOL_SIZE"), read("POOL_TTL")] },
      { relPath: POOL, rows: [] },
    ]);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const build = async (overrides: Partial<DocReferenceBuilderDeps> = {}) =>
    new DocReferenceBuilder({
      splitter: new MarkdownDocSectionSplitter({ maxChunkSize: 2500 }),
      readProjectFile: (_root, relPath) => docs[relPath] ?? samples[relPath],
      history,
      trackedEnvNames: {
        accountedFor: async (_root, names) => {
          asked.push([...names]);
          if (gitFails) throw new Error("no git");
          return new Set(names.filter((name) => accounted.has(name)));
        },
        sampleFiles: async () => Object.keys(samples),
      },
      ...overrides,
    }).onCollectionComplete({
      projectRoot: "/repo",
      graphDb: db,
      fileContentHashes: new Map([
        ...Object.entries(docs).map(([relPath, text]) => [relPath, `h${text}`] as [string, string]),
        [CONFIG, "c"],
        [POOL, "p"],
      ]),
      runCoversCorpus: true,
    });
  const edges = async () =>
    (await db.docReferenceEdgesOf({ docRelPaths: Object.keys(docs), limit: 50 })).rows.map((row) => [
      row.kind,
      row.mention,
      row.targetRelPath,
    ]);
  const broken = async () => (await db.docBrokenReferences({ limit: 50 })).rows.map((row) => [row.kind, row.mention]);
  const dirty = async () =>
    (await db.listDirtyDocSections({ excludeGlobs: [], offset: 0, limit: 50 })).rows.flatMap((row) =>
      row.changedTargets.map((target) => target.targetKey),
    );

  it("links a read name, breaks one nothing defines, and keeps a constant's symbol edge", async () => {
    await build();
    expect(await edges()).toEqual([
      ["env", "POOL_SIZE", CONFIG],
      ["symbol", "POOL_LIMIT", CONFIG],
    ]);
    expect(await broken()).toEqual([["env", "POOL_GONE"]]);
  });

  it.each([
    ["a document under the section floor", ""],
    ["a sectioned document", "Prose long enough for this section to stand on its own in the index. ".repeat(12)],
  ])("reads the fences of %s for env assignments, never for symbols", async (_label, filler) => {
    docs[GUIDE] =
      `# Guide\n\n${filler}\n\n## Shell\n\n${filler} x\n\n\`\`\`bash\nPOOL_SIZE=1 run\nexport POOL_GONE=2\nopenPool()\n\`\`\`\n`;
    await build();
    expect(await edges()).toEqual([["env", "POOL_SIZE", CONFIG]]);
    expect(await broken()).toEqual([["env", "POOL_GONE"]]);
  });

  it("asks git once, for the unread names of a known family only", async () => {
    docs[OTHER] = "# Other\n\n`UNKNOWN_NAME`, `POOL_TTL`.\n";
    await build();
    expect(asked).toEqual([["POOL_GONE", "POOL_LIMIT"]]);
  });

  it("never breaks a name tracked text accounts for, nor any name when git cannot answer", async () => {
    accounted = new Set(["POOL_GONE", "POOL_LIMIT"]);
    await build();
    expect(await broken()).toEqual([]);
    accounted = new Set();
    gitFails = true;
    await build();
    expect(await broken()).toEqual([]);
    gitFails = false;
    await build();
    expect(await broken()).toEqual([["env", "POOL_GONE"]]);
    await build({ trackedEnvNames: undefined });
    expect(await broken()).toEqual([]);
  });

  it("re-judges only the docs citing a name whose read or tracked text moved", async () => {
    docs[OTHER] = "# Other\n\n`QUEUE_SIZE`.\n";
    await build();
    expect((await build()).status).toBe("fresh");

    await db.replaceEnvVariableReadsBulk([{ relPath: POOL, rows: [read("QUEUE_SIZE")] }]);
    expect(await build()).toMatchObject({ status: "built", docsRebuilt: 1 });
    expect(await edges()).toContainEqual(["env", "QUEUE_SIZE", POOL]);

    accounted = new Set(["POOL_GONE"]);
    expect(await build()).toMatchObject({ status: "built", docsRebuilt: 1 });
    expect(await broken()).toEqual([]);
    expect((await build()).status).toBe("fresh");
  });

  it("an all-caps default stored as an alias creates no family", async () => {
    docs[GUIDE] = "# Guide\n\n`INFO_LEVEL`.\n";
    await db.replaceEnvVariableReadsBulk([
      { relPath: CONFIG, rows: [read("LOG_LEVEL"), read("INFO", 'fetch("LOG_LEVEL", "INFO")', true)] },
    ]);
    await build();
    expect(await broken()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("marks the section dirty when a read's expression changes, not when the read moves", async () => {
    await build();
    expect(await dirty()).toEqual([]);

    await db.replaceEnvVariableReadsBulk([
      { relPath: CONFIG, rows: [read("POOL_TTL")] },
      { relPath: POOL, rows: [{ ...read("POOL_SIZE"), line: 40 }, read("POOL_SIZE")] },
    ]);
    await build();
    expect(await dirty()).toEqual([]);

    await db.replaceEnvVariableReadsBulk([{ relPath: POOL, rows: [read("POOL_SIZE", "process.env.POOL_SIZE ?? 8")] }]);
    await build();
    expect(await dirty()).toEqual(["env\u0000POOL_SIZE"]);
  });

  it("keeps an acknowledged stamp through a revision rebuild and GC", async () => {
    await build();
    await db.replaceEnvVariableReadsBulk([
      { relPath: CONFIG, rows: [read("POOL_SIZE", "process.env.POOL_SIZE ?? 8"), read("POOL_TTL")] },
    ]);
    await build();
    await db.acknowledgeDocSections([{ docRelPath: GUIDE, headingPath: ["Guide"], sectionOrdinal: 0 }]);
    const meta = await db.readDocReferenceMeta();
    if (!meta) throw new Error("no meta");
    await db.writeDocReferenceMeta({ ...meta, revision: 14 });
    expect(await build()).toMatchObject({ status: "built", fullRebuild: true });
    expect(await dirty()).toEqual([]);
  });

  it("stamps no env target while the read inventory is partial, then stamps it once complete", async () => {
    await db.upsertFile({ relPath: "src/late.ts", language: "typescript" }, { fileEdges: [], methodEdges: [] });
    await build();
    const envStamps = async () =>
      (await db.storedDocSectionStamps()).map((s) => s.targetKey).filter((key) => key.startsWith("env"));
    expect(await envStamps()).toEqual([]);
    await db.replaceEnvVariableReadsBulk([
      { relPath: "src/late.ts", rows: [read("POOL_SIZE", "process.env.POOL_SIZE ?? 1")] },
    ]);
    await build();
    expect(await envStamps()).toEqual(["env\u0000POOL_SIZE"]);
    expect(await dirty()).toEqual([]);
  });

  it("answers a file's citers without the env edges it happens to read", async () => {
    await build();
    expect((await db.docReferencesToFiles([CONFIG], 10)).rows.map((row) => row.kind)).toEqual(["symbol"]);
  });

  it("yields no env reference for a changelog", async () => {
    docs = { "CHANGELOG.md": "# Changelog\n\nRemoved `POOL_GONE`, added `POOL_SIZE`.\n" };
    await build();
    expect(await broken()).toEqual([]);
    expect((await edges()).filter(([kind]) => kind === "env")).toEqual([]);
  });

  describe("readUndocumentedEnvVariables", () => {
    it("lists unread-about names, documented families first, and drops samples, aliases and platform names", async () => {
      samples = { ".env.example": "# Pool\nexport SAMPLE_KEY=1\n#OPTIONAL_KEY=\n" };
      await db.replaceEnvVariableReadsBulk([
        {
          relPath: CONFIG,
          rows: [read("POOL_SIZE"), read("POOL_TTL"), read("HOME"), read("SAMPLE_KEY"), read("OPTIONAL_KEY")],
        },
        { relPath: POOL, rows: [read("AAA_KEY"), read("OLD_NAME", "env(…)", true), read("ZED_KEY")] },
        { relPath: "src/late.ts", rows: [read("ZED_KEY")] },
      ]);
      await build();
      const report = await readUndocumentedEnvVariables(db);
      expect(report.built).toBe(true);
      expect(report.rows.map((row) => [row.name, row.familyDocumented, row.reads.length])).toEqual([
        ["POOL_TTL", true, 1],
        ["ZED_KEY", false, 2],
        ["AAA_KEY", false, 1],
      ]);
      expect(report.rows[0]?.reads).toEqual([{ relPath: CONFIG, line: 3 }]);
    });

    it("counts a symbol edge as documentation, an archive doc's edge not", async () => {
      docs = {
        [GUIDE]: "# Guide\n\n`POOL_LIMIT[0]`\n",
        "docs/superpowers/plans/old.md": "# Old\n\n`POOL_TTL`\n",
      };
      await db.replaceEnvVariableReadsBulk([{ relPath: CONFIG, rows: [read("POOL_LIMIT"), read("POOL_TTL")] }]);
      await build();
      expect((await readUndocumentedEnvVariables(db)).rows.map((row) => row.name)).toEqual(["POOL_TTL"]);
    });

    it("counts only documented families once one exists, every row while none does", async () => {
      await db.replaceEnvVariableReadsBulk([
        { relPath: CONFIG, rows: [read("POOL_SIZE"), read("POOL_TTL"), read("KNOB_A"), read("KNOB_B")] },
      ]);
      await build();
      expect(countUndocumentedEnvVariables(await readUndocumentedEnvVariables(db))).toEqual({ reported: 1, total: 3 });

      // The forgotten sibling is documented: the private knobs do not take its place.
      docs[GUIDE] = "# Guide\n\n`POOL_SIZE` and `POOL_TTL`.\n";
      await build();
      expect(countUndocumentedEnvVariables(await readUndocumentedEnvVariables(db))).toEqual({ reported: 0, total: 2 });

      docs[GUIDE] = "# Guide\n\nPlain.\n";
      await build();
      expect(countUndocumentedEnvVariables(await readUndocumentedEnvVariables(db))).toEqual({ reported: 4, total: 4 });
    });

    it("counts nothing while the inventory is not built", async () => {
      expect(countUndocumentedEnvVariables(await readUndocumentedEnvVariables(db))).toBeUndefined();
    });

    it("answers not built, with no rows, before the reads or the env edges exist", async () => {
      expect(await readUndocumentedEnvVariables(db)).toMatchObject({ built: false, rows: [] });
      await build();
      expect((await readUndocumentedEnvVariables(db)).built).toBe(true);
    });
  });
});
