/** `tea-rags boundaries import | sync | check` (bd tea-rags-mcp-r8hme.55.9). */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  runBoundariesCheck,
  runBoundariesImport,
  runBoundariesSync,
  type BoundariesCommandDeps,
  type BoundaryGraphSession,
} from "../../../src/cli/commands/boundaries.js";
import { createCli } from "../../../src/cli/create-cli.js";
import type { GraphDbClientPool } from "../../../src/core/adapters/duckdb/pool.js";
import { GraphFacade } from "../../../src/core/api/internal/facades/graph-facade.js";
import { BoundaryLinterOps } from "../../../src/core/api/internal/ops/boundary-linter-ops.js";
import type { BoundaryPolicy } from "../../../src/core/contracts/types/boundary-policy.js";
import type { FileDependencyGraph } from "../../../src/core/contracts/types/codegraph.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/index.js";
import {
  createTemporaryBoundaryProject,
  type TemporaryBoundaryProject,
} from "../../core/adapters/boundary-linters/temporary-boundary-project.js";

const opened = vi.hoisted(() => ({ linterModules: 0, contexts: 0, qdrant: 0, duckdb: 0 }));

vi.mock("../../../src/core/adapters/boundary-linters/index.js", async (importOriginal) => {
  opened.linterModules++;
  return importOriginal();
});
vi.mock("../../../src/bootstrap/factory.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createAppContext: async () => {
    opened.contexts++;
    throw new Error("the app context was opened");
  },
}));
vi.mock("@qdrant/js-client-rest", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  QdrantClient: class {
    constructor() {
      opened.qdrant++;
    }
  },
}));
vi.mock("@duckdb/node-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  DuckDBInstance: {
    create: async () => {
      opened.duckdb++;
      throw new Error("DuckDB was opened");
    },
  },
}));

const ROOT = "/repo";
const YML = ".tea-rags/boundaries.yml";

type LinterUseCases = BoundariesCommandDeps["linters"];

function harness(linters: Partial<LinterUseCases>, graph?: Partial<BoundaryGraphSession>) {
  const out: string[] = [];
  const err: string[] = [];
  const close = vi.fn(async () => Promise.resolve());
  const openGraph = vi.fn(async () =>
    Promise.resolve(graph && ({ ...graph, close } as unknown as BoundaryGraphSession)),
  );
  const deps: BoundariesCommandDeps = {
    linters: {
      importDraft: vi.fn(),
      sync: async () => Promise.resolve([]),
      checkLinters: async () => Promise.resolve([]),
      ...linters,
    },
    openGraph,
    out: (text) => out.push(text),
    errOut: (text) => err.push(text),
  };
  return { deps, openGraph, close, out: () => out.join(""), err: () => err.join("") };
}

const inSync: LinterUseCases["checkLinters"] = async () => Promise.resolve([{ linterId: "eslint", state: "inSync" }]);

/** `count` layers, each importing the next: that many forbidden layer pairs, 30 file edges each. */
function forbiddenChain(count: number): { graph: FileDependencyGraph; policy: BoundaryPolicy } {
  const names = Array.from({ length: count + 1 }, (_value, index) => `layer${index}`);
  const files = names.flatMap((name) =>
    Array.from({ length: 30 }, (_value, index) => ({
      relPath: `${name}/f${index}.ts`,
      language: "typescript",
      symbolCount: 1,
    })),
  );
  const edges = names.slice(0, count).flatMap((name, layerIndex) =>
    Array.from({ length: 30 }, (_value, index) => ({
      sourceRelPath: `${name}/f${index}.ts`,
      targetRelPath: `${names[layerIndex + 1]}/f${index}.ts`,
      callWeight: 1,
      importText: "x",
    })),
  );
  const layers = names.map((name) => ({ name, paths: [`${name}/**`], mayDependOn: [] }));
  return {
    graph: { files: [...files, { relPath: "tool/x.go", language: "go", symbolCount: 1 }], edges },
    policy: { ruleSets: [{ source: YML, layers, exceptions: [] }] },
  };
}

/** The facade the architecture report answers through, over an in-memory graph. */
function sessionOver(graph: FileDependencyGraph, policy: BoundaryPolicy): Partial<BoundaryGraphSession> {
  const graphDb = {
    readFileDependencyGraph: vi.fn().mockResolvedValue(graph),
    readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
    readTemporalCochangeGraph: vi.fn().mockResolvedValue({ meta: null, edges: [] }),
    readTypeNameRows: vi.fn().mockResolvedValue([]),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const entry = { collectionName: "code_x", name: "x", path: ROOT };
  const facade = new GraphFacade({
    pool: { acquireReader: vi.fn().mockResolvedValue({ graphDb, symbolTable: {} }) } as unknown as GraphDbClientPool,
    collectionRegistry: {
      findByName: () => entry,
      findByPath: () => entry,
      list: () => [entry],
      get: () => entry,
    } as unknown as CollectionRegistry,
    readBoundaryPolicy: () => ({ state: "declared", policy }),
  });
  return {
    getArchitectureReport: async ({ path: _path, ...request }) =>
      facade.getArchitectureReport({ collection: "code_x", ...request }),
    listProductionLanguages: async () => facade.listProductionLanguages({ collection: "code_x" }),
    countPermissionUses: async (ruleSet) => facade.countBoundaryPermissionUses({ collection: "code_x" }, ruleSet),
  };
}

function judgedSession(count: number): Partial<BoundaryGraphSession> {
  const { graph, policy } = forbiddenChain(count);
  return sessionOver(graph, policy);
}

describe("boundaries check", () => {
  it("lists every violation with every edge, and exits 1", async () => {
    const { deps, out, close } = harness({ checkLinters: inSync }, judgedSession(60));

    expect(await runBoundariesCheck({ root: ROOT }, deps)).toBe(1);
    expect(out().match(/^ {2}layer\d+ -> layer\d+ /gm)).toHaveLength(60);
    expect(out().match(/f\d+\.ts -> /g)).toHaveLength(60 * 30);
    expect(out()).toContain("60 violations");
    expect(close).toHaveBeenCalledOnce();
  });

  it("exits 0 when all agrees, and still names a language it did not judge", async () => {
    const { graph, policy } = forbiddenChain(1);
    const allowing: BoundaryPolicy = {
      ruleSets: policy.ruleSets.map((ruleSet) => ({
        ...ruleSet,
        layers: ruleSet.layers.map((layer) =>
          layer.name === "layer0" ? { ...layer, mayDependOn: [{ layer: "layer1" }] } : layer,
        ),
      })),
    };
    const { deps, out } = harness({ checkLinters: inSync }, sessionOver(graph, allowing));

    expect(await runBoundariesCheck({ root: ROOT }, deps)).toBe(0);
    expect(out()).toMatch(/Judged: typescript/);
    expect(out()).toMatch(/NOT judged: go/);
    expect(out()).toContain("eslint: in sync");
  });

  it.each([
    { linterId: "eslint", state: "stale", relPaths: ["g.mjs"], remedy: "Run sync" },
    { linterId: "eslint", state: "notWired", relPaths: ["eslint.config.js"], remedy: "add the import" },
    { linterId: "eslint", state: "overridden", relPaths: ["src"], remedy: "remove it" },
    { linterId: "eslint", state: "unsupported", configPath: ".eslintrc", reason: "legacy format" },
  ] as const)("exits 1 on a linter that is $state", async (check) => {
    const { deps, out, openGraph } = harness({ checkLinters: async () => Promise.resolve([check]) });

    expect(await runBoundariesCheck({ root: ROOT, lintersOnly: true }, deps)).toBe(1);
    expect(out()).toContain("reason" in check ? check.reason : check.remedy);
    expect(openGraph).not.toHaveBeenCalled();
  });

  it("exits 2 without an index, names --linters-only and still reports the linters", async () => {
    const { deps, out } = harness({ checkLinters: inSync });

    expect(await runBoundariesCheck({ root: ROOT }, deps)).toBe(2);
    expect(out()).toMatch(/no index/i);
    expect(out()).toContain("--linters-only");
    expect(out()).toContain("eslint: in sync");
  });

  it("exits 2 when the linter cannot run, the declaration is invalid or the graph is missing", async () => {
    const failed = harness({
      checkLinters: async () =>
        Promise.resolve([{ linterId: "eslint", state: "failed", reason: "not installed", remedy: "npm install" }]),
    });
    expect(await runBoundariesCheck({ root: ROOT, lintersOnly: true }, failed.deps)).toBe(2);
    expect(failed.out()).toMatch(/not installed[^]*npm install/);

    const invalid = harness({ checkLinters: async () => Promise.reject(new Error("version: required, must be 1")) });
    expect(await runBoundariesCheck({ root: ROOT }, invalid.deps)).toBe(2);
    expect(invalid.err()).toContain("version: required, must be 1");

    const noGraph = harness(
      { checkLinters: inSync },
      { getArchitectureReport: async () => Promise.resolve({ summary: {}, violations: {} } as never) },
    );
    expect(await runBoundariesCheck({ root: ROOT }, noGraph.deps)).toBe(2);
    expect(noGraph.out()).toMatch(/codegraph/);

    const brokenGraph = harness(
      { checkLinters: inSync },
      { getArchitectureReport: async () => Promise.reject(new Error("database is locked")) },
    );
    expect(await runBoundariesCheck({ root: ROOT }, brokenGraph.deps)).toBe(2);
    expect(brokenGraph.out()).toContain("database is locked");
    expect(brokenGraph.close).toHaveBeenCalledOnce();
  });

  it("exits 0 and says so when nothing is declared, without opening the index", async () => {
    const { deps, out, openGraph } = harness({ checkLinters: async () => Promise.resolve(undefined) });

    expect(await runBoundariesCheck({ root: ROOT }, deps)).toBe(0);
    expect(out()).toMatch(/\/repo\/\.tea-rags\/boundaries\.yml.*nothing is declared/i);
    expect(openGraph).not.toHaveBeenCalled();
  });

  it("prints one JSON object with --json, failures included", async () => {
    const { deps, out } = harness({ checkLinters: inSync }, judgedSession(2));
    expect(await runBoundariesCheck({ root: ROOT, json: true }, deps)).toBe(1);
    expect(JSON.parse(out())).toMatchObject({
      root: ROOT,
      declared: true,
      exitCode: 1,
      linters: [{ linterId: "eslint", state: "inSync" }],
      code: { state: "judged", violations: [{ kind: "forbidden" }, {}], languages: { notJudged: ["go"] } },
    });

    const invalid = harness({ checkLinters: async () => Promise.reject(new Error("bad yml")) });
    expect(await runBoundariesCheck({ root: ROOT, json: true }, invalid.deps)).toBe(2);
    expect(JSON.parse(invalid.out())).toMatchObject({ exitCode: 2, failure: { reason: "bad yml" } });
  });
});

describe("boundaries sync", () => {
  it("prints the written files, the rules the linter cannot express and the wiring hint", async () => {
    const { deps, out } = harness({
      sync: async () =>
        Promise.resolve([
          { linterId: "legacy", state: "unsupported", configPath: ".legacyrc", reason: "legacy format" },
          {
            linterId: "eslint",
            state: "rendered",
            writtenRelPaths: ["gen.mjs"],
            inexpressible: ["alias @x"],
            verification: { state: "notWired", relPaths: ["eslint.config.js"] },
            wiringHint: "import it",
          },
        ]),
    });

    expect(await runBoundariesSync({ root: ROOT }, deps)).toBe(0);
    for (const text of ["legacy format", "gen.mjs", "alias @x", "import it"]) expect(out()).toContain(text);
  });

  it("leaves the hint out once the linter loads the file, and says when nothing is declared", async () => {
    const wired = harness({
      sync: async () =>
        Promise.resolve([
          {
            linterId: "eslint",
            state: "rendered",
            writtenRelPaths: [],
            inexpressible: [],
            verification: { state: "inSync" },
            wiringHint: "import it",
          },
        ]),
    });
    await runBoundariesSync({ root: ROOT }, wired.deps);
    expect(wired.out()).toContain("up to date");
    expect(wired.out()).not.toContain("import it");

    const undeclared = harness({ sync: async () => Promise.resolve(undefined) });
    expect(await runBoundariesSync({ root: ROOT }, undeclared.deps)).toBe(0);
    expect(undeclared.out()).toMatch(/nothing is declared/i);
  });
});

describe("boundaries import", () => {
  const draft = {
    linterId: "eslint",
    draftRelPath: ".tea-rags/boundaries.draft.yml",
    layerCount: 5,
    untranslated: ["ban on lodash", "ban on x"],
    usageKnown: true,
  };

  it("counts in the index when there is one, and states what an import cannot see", async () => {
    const { graph, policy } = forbiddenChain(1);
    const uses: unknown[] = [];
    const { deps, out } = harness(
      {
        importDraft: async (_root, _linterId, options) => {
          uses.push(
            await options?.countPermissionUses?.({
              ...policy.ruleSets[0],
              layers: policy.ruleSets[0].layers.map((layer) => ({ ...layer, mayDependOn: [{ layer: "layer1" }] })),
            }),
          );
          return draft;
        },
      },
      sessionOver(graph, policy),
    );

    expect(await runBoundariesImport({ root: ROOT }, deps)).toBe(0);
    expect(uses).toEqual([
      [
        { layer: "layer0", permission: "layer1", edgeCount: 30 },
        { layer: "layer1", permission: "layer1", edgeCount: 0 },
      ],
    ]);
    expect(out()).toContain(".tea-rags/boundaries.draft.yml");
    expect(out()).toMatch(/2 rules/);
    expect(out()).toMatch(/match no existing file/);
    expect(out()).toMatch(/path aliases/);
    expect(out()).not.toMatch(/nearly empty/);
  });

  it("goes on without usage counts when the index cannot be read, and says why the draft is nearly empty", async () => {
    const { deps, out, err } = harness({
      importDraft: async (_root, _linterId, options) => {
        expect(await options?.countPermissionUses?.({ source: "x", layers: [], exceptions: [] })).toBeUndefined();
        return { ...draft, layerCount: 0, usageKnown: false };
      },
    });
    deps.openGraph = async () => Promise.reject(new Error("Qdrant is down"));

    expect(await runBoundariesImport({ root: ROOT }, deps)).toBe(0);
    expect(err()).toContain("Qdrant is down");
    expect(out()).toMatch(/usage.*unknown/i);
    expect(out()).toMatch(/nearly empty[^]*path aliases/);
  });

  it("exits 1 with the reason when the draft is refused", async () => {
    const { deps, err } = harness({ importDraft: async () => Promise.reject(new Error("already exists")) });

    expect(await runBoundariesImport({ root: ROOT }, deps)).toBe(1);
    expect(err()).toContain("already exists");
  });
});

describe("boundaries through the real command line", () => {
  let project: TemporaryBoundaryProject;
  const written: string[] = [];

  beforeEach(() => {
    written.length = 0;
    process.env.TEA_RAGS_DATA_DIR = `${ROOT}-no-such-data-dir`;
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    vi.spyOn(process.stdout, "write").mockImplementation((text, ...rest) => {
      written.push(String(text));
      const done = rest.find((argument) => typeof argument === "function");
      done?.();
      return true;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.TEA_RAGS_DATA_DIR;
  });

  it("loads no linter code to build the command line or its help", async () => {
    const help = await createCli([]).getHelp();

    expect(help).toContain("boundaries");
    expect(opened.linterModules).toBe(0);
  });

  it("opens neither Qdrant nor DuckDB nor an app context with --linters-only", async () => {
    project = createTemporaryBoundaryProject([
      { relPath: YML, content: 'version: 1\nlayers:\n  a: { paths: ["a/**"], mayDependOn: [] }\n' },
      { relPath: ".eslintrc.json", content: "{}" },
    ]);

    const dataDir = join(project.root, "data");
    mkdirSync(dataDir);
    process.env.TEA_RAGS_DATA_DIR = dataDir;
    new CollectionRegistry(dataDir).record({
      collectionName: "code_x",
      path: realpathSync(project.root),
      embeddingModel: "m",
      embeddingDimensions: 1,
      qdrantUrl: "http://localhost:1",
      indexedAt: "2026-12-27T00:00:00.000Z",
      teaRagsVersion: "0.0.0",
      chunksCount: 1,
    });

    await createCli(["boundaries", "check", project.root, "--linters-only"]).parseAsync();

    expect(written.join("")).toContain("flat config");
    expect(process.exit).toHaveBeenCalledWith(1);
    expect(opened.linterModules).toBe(1);
    expect(opened).toMatchObject({ contexts: 0, qdrant: 0, duckdb: 0 });

    // The control: the same project without the flag does reach for the index.
    await createCli(["boundaries", "check", project.root]).parseAsync();
    project.cleanup();
    expect(opened.contexts).toBe(1);
    expect(process.exit).toHaveBeenLastCalledWith(2);
  });

  it("serves the use cases of the core class", () => {
    const linters: LinterUseCases = new BoundaryLinterOps();
    expect(linters).toBeDefined();
  });
});
