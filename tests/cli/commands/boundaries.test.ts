/** `tea-rags boundaries import | sync | check` (bd tea-rags-mcp-r8hme.55.9). */
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recomputeGraphCommand, type TreeGraphWait } from "../../../src/cli/commands/boundaries-check.js";
import {
  runBoundariesCheck,
  runBoundariesImport,
  runBoundariesSync,
  type BoundariesCommandDeps,
  type BoundaryGraphSession,
} from "../../../src/cli/commands/boundaries.js";
import { createCli } from "../../../src/cli/create-cli.js";
import type { GraphDbClientPool } from "../../../src/core/adapters/duckdb/pool.js";
import { GraphFacade, type GraphFacadeDeps } from "../../../src/core/api/internal/facades/graph-facade.js";
import { BoundaryLinterOps } from "../../../src/core/api/internal/ops/boundary-linter-ops.js";
import type { BoundaryPolicy } from "../../../src/core/contracts/types/boundary-policy.js";
import type { FileDependencyGraph } from "../../../src/core/contracts/types/codegraph.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/index.js";
import {
  DEV_ONLY_PACKAGE,
  devOnlyChainGraph,
  devOnlyChainPolicy,
  readDevOnlyChainImports,
} from "../../core/__helpers__/dev-only-chain-fixture.js";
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
function sessionOver(
  graph: FileDependencyGraph,
  policy: BoundaryPolicy,
  facadeDeps: Partial<GraphFacadeDeps> = {},
): Partial<BoundaryGraphSession> {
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
    ...facadeDeps,
  });
  return {
    getArchitectureReport: async ({ path: _path, ...request }) =>
      facade.getArchitectureReport({ collection: "code_x", ...request }),
    listProductionLanguages: async () => facade.listProductionLanguages({ collection: "code_x" }),
    countPermissionUses: async (ruleSet) => facade.countBoundaryPermissionUses({ collection: "code_x" }, ruleSet),
    readUnfinishedEnrichment: async () => Promise.resolve(undefined),
    listLayerOwnedLanguages: async () => facade.listLayerOwnedLanguages({ collection: "code_x" }),
    listChangedCodeFiles: async () => Promise.resolve([]),
    listLayerFilesMissingFromGraph: async () => Promise.resolve([]),
    findOutdatedGraph: async () => Promise.resolve(undefined),
    isInGitRepository: () => true,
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

  it("exits 1 on a forbidden import between layer files only a test reaches (bd tea-rags-mcp-r8hme.55.15)", async () => {
    const session = sessionOver(devOnlyChainGraph(), devOnlyChainPolicy(), {
      readIndexedFileImports: readDevOnlyChainImports,
      readDeclaredTestDependencies: () => ({ developmentOnly: [DEV_ONLY_PACKAGE], runtime: [] }),
    });
    const { deps, out } = harness({ checkLinters: inSync }, session);

    expect(await runBoundariesCheck({ root: ROOT }, deps)).toBe(1);
    expect(out()).toContain("src/cli/command.ts -> src/adapters/linter.ts");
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
});

type Report = Awaited<ReturnType<BoundaryGraphSession["getArchitectureReport"]>>;
type Marker = NonNullable<Report["workingTree"]>;

const marker = (fields: Partial<Marker> = {}): Marker => ({
  tree: ROOT,
  indexedCommit: "a",
  treeCommit: "a",
  indexedDirty: false,
  changedFiles: 0,
  deletedFiles: 0,
  floors: [],
  ...fields,
});

/** One allowed import, so nothing but what a test adds can fail the check. */
function allowedSession(): Partial<BoundaryGraphSession> {
  const { graph, policy } = forbiddenChain(1);
  const allowing: BoundaryPolicy = {
    ruleSets: policy.ruleSets.map((ruleSet) => ({
      ...ruleSet,
      layers: ruleSet.layers.map((layer) =>
        layer.name === "layer0" ? { ...layer, mayDependOn: [{ layer: "layer1" }] } : layer,
      ),
    })),
  };
  return sessionOver(graph, allowing);
}

/** `markers[n]` rides on the n-th report; the last one on every report after it. */
function withMarkers(base: Partial<BoundaryGraphSession>, ...markers: Marker[]) {
  let calls = 0;
  const getArchitectureReport = vi.fn(async (request: Parameters<BoundaryGraphSession["getArchitectureReport"]>[0]) => {
    const report = await (base.getArchitectureReport as BoundaryGraphSession["getArchitectureReport"])(request);
    return { ...report, workingTree: markers[Math.min(calls++, markers.length - 1)] };
  });
  return { ...base, getArchitectureReport };
}

/** The clock moves only when the code sleeps: the number of polls depends on `limitMs` alone, never on the load. */
function simulatedTreeGraphWait(limitMs: number): TreeGraphWait {
  let elapsedMs = 0;
  return {
    limitMs,
    pollMs: 1,
    now: () => elapsedMs,
    sleep: async (ms) => {
      elapsedMs += ms;
    },
  };
}

async function checkWith(graph: Partial<BoundaryGraphSession>) {
  const run = harness({ checkLinters: inSync }, graph);
  run.deps.treeGraphWait = simulatedTreeGraphWait(40);
  return { ...run, code: await runBoundariesCheck({ root: ROOT }, run.deps) };
}

describe("boundaries check exits 0 only for what it really checked", () => {
  it("exits 2 on a code graph without files", async () => {
    const { code, out } = await checkWith({ ...allowedSession(), listProductionLanguages: async () => [] });

    expect(code).toBe(2);
    expect(out()).toMatch(/graph has no files/);
    expect(out()).toContain("--wait-enrichments");
  });

  it("exits 2 while the codegraph enrichment is unfinished or failed", async () => {
    const { code, out } = await checkWith({
      ...allowedSession(),
      readUnfinishedEnrichment: async () => "Codegraph enrichment is in_progress",
    });

    expect(code).toBe(2);
    expect(out()).toContain("Codegraph enrichment is in_progress");
    expect(out()).toContain("--wait-enrichments");
  });

  it("exits 2 when layers own files and not one import was judged, naming the languages", async () => {
    const { graph, policy } = forbiddenChain(1);
    const unevidenced = { ...graph, edges: graph.edges.map((edge) => ({ ...edge, importText: undefined })) };
    const { code, out } = await checkWith(sessionOver(unevidenced, policy));

    expect(code).toBe(2);
    expect(out()).toMatch(/nothing could be checked.*typescript/i);
    expect(out()).not.toMatch(/nothing could be checked.*go/i);
  });

  it("exits 2 when the declared layers own no indexed file (Ruling JJ)", async () => {
    const { graph } = forbiddenChain(1);
    const elsewhere: BoundaryPolicy = {
      ruleSets: [{ source: YML, layers: [{ name: "a", paths: ["nowhere/**"], mayDependOn: [] }], exceptions: [] }],
    };
    const { code, out } = await checkWith(sessionOver(graph, elsewhere));

    expect(code).toBe(2);
    expect(out()).toMatch(/no indexed file belongs to any declared layer/i);
  });

  it("retries while the tree graph is building, and judges once it is ready", async () => {
    const graph = withMarkers(
      { ...allowedSession(), listChangedCodeFiles: async () => ["layer0/f0.ts"] },
      marker({ changedFiles: 1, treeGraphUnavailable: "building" }),
      marker({ changedFiles: 1, treeGraphUnavailable: "queued: 1 build ahead" }),
      marker({ changedFiles: 1, floors: ["codegraph"] }),
    );
    const { code, out } = await checkWith(graph);

    expect(code).toBe(0);
    expect(graph.getArchitectureReport).toHaveBeenCalledTimes(3);
    expect(out()).not.toContain("layer0/f0.ts");
  });

  it("exits 2 when the tree graph stays unready, naming the files judged by the index", async () => {
    const graph = withMarkers(
      { ...allowedSession(), listChangedCodeFiles: async () => ["layer0/f0.ts"] },
      marker({ changedFiles: 1, treeGraphUnavailable: "building" }),
    );
    const { code, out } = await checkWith(graph);

    expect(code).toBe(2);
    expect(out()).toContain("layer0/f0.ts");
    expect(out()).toMatch(/Run the check again/);
  });

  it("does not retry a failed tree graph, and advises a reindex", async () => {
    const graph = withMarkers(
      { ...allowedSession(), listChangedCodeFiles: async () => ["layer0/f0.ts"] },
      marker({ changedFiles: 1, treeGraphUnavailable: "tree graph build failed: out of memory" }),
    );
    const { code, out } = await checkWith(graph);

    expect(code).toBe(2);
    expect(graph.getArchitectureReport).toHaveBeenCalledOnce();
    expect(out()).toContain("out of memory");
    expect(out()).toContain("--wait-enrichments");
    expect(out()).not.toMatch(/Run the check again/);
  });

  it("is not stopped by changed files that are not code, and names the unparsed ones", async () => {
    const graph = withMarkers(
      allowedSession(),
      marker({ changedFiles: 2, indexOnlyFiles: 1, deletedFiles: 1, unparsed: ["layer0/broken.ts"] }),
    );
    const { code, out } = await checkWith(graph);

    expect(code).toBe(0);
    expect(out()).toContain("layer0/broken.ts");
    expect(out()).not.toMatch(/reindex/i);
  });

  it("counts, in one line, the rules an in-sync linter cannot enforce", async () => {
    const { deps, out } = harness({
      checkLinters: async () => Promise.resolve([{ linterId: "eslint", state: "inSync", inexpressibleCount: 3 }]),
    });

    expect(await runBoundariesCheck({ root: ROOT, lintersOnly: true }, deps)).toBe(0);
    expect(out()).toMatch(/eslint: in sync.*3 rules it cannot enforce/);
  });
});

describe("boundaries keeps a finished result", () => {
  const failingClose = async () => Promise.reject(new Error("pool is gone"));

  it("when closing the index fails, in check and in import", async () => {
    const check = harness({ checkLinters: inSync }, allowedSession());
    const open = check.deps.openGraph;
    check.deps.openGraph = async (root) => ({ ...((await open(root)) as BoundaryGraphSession), close: failingClose });
    expect(await runBoundariesCheck({ root: ROOT }, check.deps)).toBe(0);
    expect(check.err()).toContain("pool is gone");

    const imported = harness({
      importDraft: async (_root, _linterId, options) => {
        await options?.countPermissionUses?.({ source: "x", layers: [], exceptions: [] });
        return {
          linterId: "eslint",
          draftRelPath: ".tea-rags/boundaries.draft.yml",
          layerCount: 0,
          untranslated: [],
          usageKnown: true,
        };
      },
    });
    imported.deps.openGraph = async () =>
      ({ countPermissionUses: async () => [], close: failingClose }) as unknown as BoundaryGraphSession;
    expect(await runBoundariesImport({ root: ROOT }, imported.deps)).toBe(0);
    expect(imported.out()).toMatch(/at least one layer/i);
    expect(imported.out()).not.toMatch(/Review the draft, then save it/);
  });
});

describe("boundaries on the real command line, addressing", () => {
  let project: TemporaryBoundaryProject;
  const stdout: string[] = [];
  const stderr: string[] = [];

  beforeEach(() => {
    stdout.length = 0;
    stderr.length = 0;
    project = createTemporaryBoundaryProject([
      { relPath: YML, content: 'version: 1\nlayers:\n  a: { paths: ["a/**"], mayDependOn: [] }\n' },
      { relPath: "src/a.ts", content: "export {};\n" },
    ]);
    process.env.TEA_RAGS_DATA_DIR = join(project.root, "data");
    mkdirSync(process.env.TEA_RAGS_DATA_DIR);
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    for (const [stream, sink] of [
      [process.stdout, stdout],
      [process.stderr, stderr],
    ] as const) {
      vi.spyOn(stream, "write").mockImplementation((text, ...rest) => {
        sink.push(String(text));
        const done = rest.find((argument) => typeof argument === "function");
        done?.();
        return true;
      });
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.TEA_RAGS_DATA_DIR;
    project.cleanup();
  });

  const run = async (...argv: string[]) => createCli(["boundaries", ...argv]).parseAsync();

  it("finds the declaration above the given directory, through a link too, and prints that root", async () => {
    symlinkSync(join(project.root, "src"), join(project.root, "data", "link"));

    await run("check", join(project.root, "src"), "--linters-only");

    expect(stdout.join("")).toContain(`Declared boundaries of ${realpathSync(project.root)}`);
    expect(process.exit).toHaveBeenLastCalledWith(0);

    stdout.length = 0;
    await run("sync", join(project.root, "src"));
    expect(stdout.join("")).toContain(`Project root: ${realpathSync(project.root)}`);
  });

  it("does not judge a nested declaration by the index of the directory above it", async () => {
    project.writeFiles([
      { relPath: ".git/HEAD", content: "ref: refs/heads/main\n" },
      {
        relPath: "pkg/.tea-rags/boundaries.yml",
        content: "version: 1\nlayers:\n  a: { paths: [a], mayDependOn: [] }\n",
      },
    ]);
    new CollectionRegistry(join(project.root, "data")).record({
      collectionName: "code_x",
      path: realpathSync(project.root),
      embeddingModel: "m",
      embeddingDimensions: 1,
      qdrantUrl: "http://localhost:1",
      indexedAt: "2026-12-27T00:00:00.000Z",
      teaRagsVersion: "0.0.0",
      chunksCount: 1,
    });
    const { contexts } = opened;

    await run("check", join(project.root, "pkg"));

    expect(stdout.join("")).toContain("no index at this root");
    expect(opened.contexts).toBe(contexts);
    expect(process.exit).toHaveBeenLastCalledWith(2);
  });

  it.each([
    ["check", 2],
    ["sync", 1],
    ["import", 1],
  ])("refuses a path that does not exist: %s exits %i", async (subcommand, exitCode) => {
    await run(subcommand, join(project.root, "no-such-dir"));

    expect(process.exit).toHaveBeenLastCalledWith(exitCode);
    expect(stderr.join("")).toContain("does not exist");
    expect(stdout.join("")).not.toContain("nothing");
  });

  it.each([[["--no-such-flag"]], [["one", "two"]]])("exits 2 on a wrong argument of check: %j", async (args) => {
    await run("check", ...args);

    expect(vi.mocked(process.exit).mock.calls[0]).toEqual([2]);
  });

  it("answers --json with JSON for a project that is not registered", async () => {
    await run("check", "--project", "nobody", "--json");

    expect(JSON.parse(stdout.join(""))).toMatchObject({ exitCode: 2, failure: { reason: expect.any(String) } });
    expect(process.exit).toHaveBeenLastCalledWith(2);
  });

  it("keeps what a linter config writes to stdout out of the JSON", async () => {
    vi.spyOn(BoundaryLinterOps.prototype, "checkLinters").mockImplementation(async () => {
      process.stdout.write("loading the config\n");
      return [];
    });

    await run("check", project.root, "--linters-only", "--json");

    expect(JSON.parse(stdout.join(""))).toMatchObject({ exitCode: 0 });
    expect(stderr.join("")).toContain("loading the config");
  });

  it("refuses --draft with --linters-only as a usage error, in JSON too (bd tea-rags-mcp-sb7uw)", async () => {
    await run("check", project.root, "--draft", "--linters-only", "--json");

    expect(vi.mocked(process.exit).mock.calls[0]).toEqual([2]);
    expect(stderr.join("")).toMatch(/--draft and --linters-only are mutually exclusive/);
  });

  it("finds a draft above the given directory, below a declaration too (bd tea-rags-mcp-sb7uw)", async () => {
    project.writeFiles([
      {
        relPath: "pkg/.tea-rags/boundaries.draft.yml",
        content: "version: 1\nlayers:\n  a: { paths: [a/**], mayDependOn: [] }\n",
      },
      { relPath: "pkg/a/x.ts", content: "export {};\n" },
    ]);

    await run("check", join(project.root, "pkg/a"), "--draft");

    expect(stdout.join("")).toContain(`Draft boundaries of ${join(realpathSync(project.root), "pkg")}`);
    expect(stdout.join("")).toContain("no index at this root");
    expect(process.exit).toHaveBeenLastCalledWith(2);
  });
});

describe("boundaries check on a tree it could not compare with the index", () => {
  const degraded = { reason: "cannot read the working tree delta", remedy: "Reindex the project" };

  it("exits 2 over a found violation, printing it as a possibly incomplete list", async () => {
    const graph = withMarkers(judgedSession(1), marker({ degraded }));
    const { code, out } = await checkWith(graph);

    expect(code).toBe(2);
    expect(out()).toContain("layer0 -> layer1");
    expect(out()).toMatch(/may be incomplete/);
    expect(out()).toContain(degraded.reason);
    expect(out()).toContain(degraded.remedy);
  });

  it("exits 2 without a violation, and --json carries the reason and the remedy", async () => {
    const { deps, out } = harness({ checkLinters: inSync }, withMarkers(allowedSession(), marker({ degraded })));

    expect(await runBoundariesCheck({ root: ROOT, json: true }, deps)).toBe(2);
    expect(JSON.parse(out())).toMatchObject({
      exitCode: 2,
      code: { incomplete: [{ reason: expect.stringContaining(degraded.reason), remedy: degraded.remedy }] },
    });
  });

  it("keeps 0 when the tree's own graph was judged and only its model edges are missing", async () => {
    const graph = withMarkers(allowedSession(), marker({ degraded, floors: ["codegraph"] }));

    expect((await checkWith(graph)).code).toBe(0);
  });

  it("leaves --linters-only alone", async () => {
    const graph = withMarkers(allowedSession(), marker({ degraded }));
    const { deps } = harness({ checkLinters: inSync }, graph);

    expect(await runBoundariesCheck({ root: ROOT, lintersOnly: true }, deps)).toBe(0);
    expect(graph.getArchitectureReport).not.toHaveBeenCalled();
  });
});

describe("boundaries check says what it did not judge", () => {
  const carved = ["a", "b", "c"].map((name) => ({ relPath: `layer0/${name}.ts`, collection: "core-code" }));

  it("exits 2, naming the sub-collections that hold source files layers own (B1)", async () => {
    const { code, out } = await checkWith({ ...judgedSession(1), listLayerFilesMissingFromGraph: async () => carved });

    expect(code).toBe(2);
    expect(out()).toContain("layer0 -> layer1");
    expect(out()).toMatch(/sub-collection core-code holds 3 source files that layers own/i);
    expect(out()).toContain("--linters-only");
  });

  it("exits 2 on source files the index does not hold, and names a few (C1)", async () => {
    const unindexed = Array.from({ length: 12 }, (_value, index) => ({ relPath: `layer0/late${index}.ts` }));
    const { code, out } = await checkWith({
      ...allowedSession(),
      listLayerFilesMissingFromGraph: async () => [...unindexed, ...carved],
    });

    expect(code).toBe(2);
    expect(out()).toMatch(/index does not hold 12 source files that layers own.*layer0\/late0\.ts.*and 2 more/i);
    expect(out()).toContain("index-codebase");
    expect(out()).toMatch(/core-code holds 3 source files/);
  });

  it("gives the reason of a file the last index run failed on (C1)", async () => {
    const { code, out } = await checkWith({
      ...allowedSession(),
      listLayerFilesMissingFromGraph: async () => [{ relPath: "layer0/locked.ts", failure: "EACCES: denied" }],
    });

    expect(code).toBe(2);
    expect(out()).toMatch(/failed on.*layer0\/locked\.ts \(EACCES: denied\)/i);
  });

  it("does not call a changed file that cannot be parsed unindexed", async () => {
    const tree = marker({ floors: ["codegraph"], changedFiles: 1, unparsed: ["layer0/new.ts"] });
    const { code, out } = await checkWith({
      ...withMarkers(allowedSession(), tree),
      listChangedCodeFiles: async () => ["layer0/new.ts"],
      listLayerFilesMissingFromGraph: async () => [{ relPath: "layer0/new.ts" }],
    });

    expect(code).toBe(2);
    expect(out()).not.toMatch(/index does not hold/i);
  });

  it("does not blame the layers' paths when the files are carved out", async () => {
    const elsewhere: BoundaryPolicy = {
      ruleSets: [{ source: YML, layers: [{ name: "a", paths: ["nowhere/**"], mayDependOn: [] }], exceptions: [] }],
    };
    const { graph } = forbiddenChain(1);
    const { code, out } = await checkWith({
      ...sessionOver(graph, elsewhere),
      listLayerFilesMissingFromGraph: async () => carved,
    });

    expect(code).toBe(2);
    expect(out()).not.toMatch(/no indexed file belongs/i);
  });

  it("exits 2 on a changed file that could not be parsed (B2)", async () => {
    const tree = marker({ floors: ["codegraph"], changedFiles: 1, unparsed: ["layer0/f0.ts"] });
    const { code, out } = await checkWith({
      ...withMarkers(allowedSession(), tree),
      listChangedCodeFiles: async () => ["layer0/f0.ts"],
    });

    expect(code).toBe(2);
    expect(out()).toMatch(/could not be parsed.*layer0\/f0\.ts/s);
  });

  it("exits 2 on every unparsed file when the changed files cannot be listed (C2)", async () => {
    const tree = marker({ floors: ["codegraph"], changedFiles: 1, unparsed: ["layer0/f0.ts"] });
    const { code, out } = await checkWith({
      ...withMarkers(allowedSession(), tree),
      listChangedCodeFiles: async () => undefined,
    });

    expect(code).toBe(2);
    expect(out()).toMatch(/could not be parsed.*layer0\/f0\.ts/s);
  });

  it("keeps 0 when only a non-code file failed to parse", async () => {
    const tree = marker({ floors: ["codegraph"], changedFiles: 1, unparsed: ["README.md"] });
    const { code } = await checkWith(withMarkers(allowedSession(), tree));

    expect(code).toBe(0);
  });

  it("says outside git that the index cannot be known current, and offers no command (B3)", async () => {
    const degraded = { reason: "not a git repository", remedy: "Run `tea-rags index-codebase`" };
    const { code, out } = await checkWith({
      ...withMarkers(judgedSession(1), marker({ degraded })),
      isInGitRepository: () => false,
    });

    expect(code).toBe(2);
    expect(out()).toContain("layer0 -> layer1");
    expect(out()).toMatch(/needs a git repository to know whether the index is current/);
    expect(out()).toContain("--linters-only");
    expect(out()).not.toContain("index-codebase");
  });

  it("offers a rebuild, and --linters-only if that changes nothing, when the graph records no import (B7, C3)", async () => {
    const { graph, policy } = forbiddenChain(1);
    const { code, out } = await checkWith(sessionOver({ ...graph, edges: [] }, policy));

    expect(code).toBe(2);
    expect(out()).toContain("--linters-only");
    expect(out()).not.toMatch(/paths match/);
    expect(out()).toMatch(/--force-enrichments codegraph.*only --linters-only applies/s);
  });

  it("names a rebuild only as help for an old graph when imports carry no text (B7)", async () => {
    const { graph, policy } = forbiddenChain(1);
    const unevidenced = { ...graph, edges: graph.edges.map((edge) => ({ ...edge, importText: undefined })) };
    const { code, out } = await checkWith(sessionOver(unevidenced, policy));

    expect(code).toBe(2);
    expect(out()).not.toMatch(/paths match/);
    expect(out()).toMatch(/older tea-rags.*--linters-only/s);
  });

  it("exits 2 when the changed files cannot be listed a second time (B8)", async () => {
    const tree = marker({ changedFiles: 1, treeGraphUnavailable: "failed" });
    const { code, out } = await checkWith({
      ...withMarkers(allowedSession(), tree),
      listChangedCodeFiles: async () => undefined,
    });

    expect(code).toBe(2);
    expect(out()).toMatch(/could not be listed/i);
  });

  it("says on stderr that it is waiting, once, and leaves --json stdout clean (B9)", async () => {
    const tree = marker({ changedFiles: 1, treeGraphUnavailable: "building" });
    const run = harness(
      { checkLinters: inSync },
      {
        ...withMarkers(allowedSession(), tree),
        listChangedCodeFiles: async () => ["layer0/f0.ts"],
      },
    );
    run.deps.treeGraphWait = simulatedTreeGraphWait(20);

    await runBoundariesCheck({ root: ROOT, json: true }, run.deps);

    expect(run.err().match(/Waiting for the graph/g)).toHaveLength(1);
    expect(() => JSON.parse(run.out()) as unknown).not.toThrow();
  });
});

describe("boundaries check on a graph an older tea-rags built (A2)", () => {
  /** An index where the graphs of `outdated` were walked by an older build; asked only about the languages layers own. */
  const upgraded = (outdated: string[]) => ({
    ...allowedSession(),
    findOutdatedGraph: vi.fn(async (languages: readonly string[]) => {
      const hit = languages.filter((language) => outdated.includes(language));
      return Promise.resolve(hit.length > 0 ? { languages: hit, command: `RECOMPUTE ${hit.join(",")}` } : undefined);
    }),
  });

  it("exits 2, naming the languages and the recompute, and keeps the judged part", async () => {
    const { code, out } = await checkWith(upgraded(["typescript"]));

    expect(code).toBe(2);
    expect(out()).toMatch(/older tea-rags.*typescript/);
    expect(out()).toContain("RECOMPUTE typescript");
    expect(out()).toMatch(/Judged: typescript/);
  });

  it("addresses the recompute to the index: its alias, else its path", () => {
    const recompute = { trajectories: new Set(["codegraph"]), languages: new Set(["go", "python"]) };

    expect(recomputeGraphCommand({ name: "x", path: ROOT }, recompute)).toBe(
      "tea-rags index-codebase --project x --force-enrichments codegraph --languages go,python",
    );
    expect(recomputeGraphCommand({ name: null, path: "/my repo" }, { ...recompute, languages: null })).toBe(
      'tea-rags index-codebase "/my repo" --force-enrichments codegraph',
    );
  });

  it("stays at 0 when no layer owns a file of the drifted language", async () => {
    const session = upgraded(["go"]);
    const { code } = await checkWith(session);

    expect(code).toBe(0);
    expect(session.findOutdatedGraph).toHaveBeenCalledWith(["typescript"]);
  });

  it("gives that one reason when the old graph is why nothing was judged", async () => {
    const { graph, policy } = forbiddenChain(1);
    const unevidenced = { ...graph, edges: graph.edges.map((edge) => ({ ...edge, importText: undefined })) };
    const { findOutdatedGraph } = upgraded(["typescript"]);
    const { code, out } = await checkWith({ ...sessionOver(unevidenced, policy), findOutdatedGraph });

    expect(code).toBe(2);
    expect(out()).toContain("RECOMPUTE typescript");
    expect(out()).not.toMatch(/nothing could be checked/i);
  });
});

describe("boundaries check --draft (bd tea-rags-mcp-sb7uw)", () => {
  const DRAFT = ".tea-rags/boundaries.draft.yml";
  const LAYERS = 'version: 1\nlayers:\n  layer0: { paths: ["layer0/**"], mayDependOn: [] }\n';
  let project: TemporaryBoundaryProject;

  beforeEach(() => {
    project = createTemporaryBoundaryProject([{ relPath: DRAFT, content: LAYERS }]);
  });
  afterEach(() => {
    project.cleanup();
  });

  const checkDraft = async (graph?: Partial<BoundaryGraphSession>, json = false) => {
    const checkLinters = vi.fn(inSync);
    const run = harness({ checkLinters }, graph);
    run.deps.treeGraphWait = simulatedTreeGraphWait(40);
    const code = await runBoundariesCheck({ root: project.root, draft: true, json }, run.deps);
    return { ...run, checkLinters, code };
  };

  it.each([
    ["absent", undefined],
    ["different", 'version: 1\nlayers:\n  other: { paths: ["other/**"], mayDependOn: [] }\n'],
    ["invalid", "layers: 7\n"],
  ])("judges the code and runs no linter while boundaries.yml is %s", async (_state, declaration) => {
    if (declaration !== undefined) project.writeFiles([{ relPath: YML, content: declaration }]);

    const { code, openGraph, checkLinters, out } = await checkDraft(judgedSession(2));

    expect(code).toBe(1);
    expect(openGraph).toHaveBeenCalledWith(project.root, { draft: true });
    expect(checkLinters).not.toHaveBeenCalled();
    expect(out()).toContain(`Draft boundaries of ${project.root}, from ${DRAFT}`);
    expect(out()).toContain("2 violations");
    expect(out()).toContain("Linters: not checked");
    expect(out()).not.toContain("No supported linter");
  });

  it("exits 0 when the code keeps to the draft", async () => {
    expect((await checkDraft(allowedSession())).code).toBe(0);
  });

  it("says in the JSON that a draft was judged and no linter was checked; plain JSON has neither key", async () => {
    const drafted = await checkDraft(judgedSession(2), true);
    expect(JSON.parse(drafted.out())).toMatchObject({
      root: project.root,
      draft: true,
      lintersChecked: false,
      declared: true,
      linters: [],
      code: { state: "judged", violations: [{}, {}] },
      exitCode: 1,
    });

    const plain = harness({ checkLinters: inSync }, judgedSession(2));
    await runBoundariesCheck({ root: project.root, json: true }, plain.deps);
    expect(Object.keys(JSON.parse(plain.out()) as object)).toEqual(["root", "declared", "linters", "code", "exitCode"]);
    expect(plain.openGraph).toHaveBeenCalledWith(project.root, { draft: undefined });
  });

  it("exits 2 with a remedy when there is no draft, though boundaries.yml is there", async () => {
    project.cleanup();
    project = createTemporaryBoundaryProject([{ relPath: YML, content: LAYERS }]);

    const text = await checkDraft(judgedSession(2));
    expect(text.code).toBe(2);
    expect(text.err()).toContain(DRAFT);
    expect(text.err()).toContain("tea-rags boundaries import");
    expect(text.out()).not.toContain("nothing is declared");
    expect(text.openGraph).not.toHaveBeenCalled();

    const json = await checkDraft(judgedSession(2), true);
    expect(JSON.parse(json.out())).toMatchObject({
      draft: true,
      declared: false,
      exitCode: 2,
      failure: { reason: expect.stringContaining(DRAFT), remedy: expect.stringContaining("boundaries import") },
    });
  });

  it("exits 2 on an invalid draft, naming the file and the key", async () => {
    project.writeFiles([{ relPath: DRAFT, content: `${LAYERS}extra: 1\n` }]);

    const { code, err, openGraph } = await checkDraft(judgedSession(2));

    expect(code).toBe(2);
    expect(err()).toMatch(/boundaries\.draft\.yml: .*extra/);
    expect(openGraph).not.toHaveBeenCalled();
  });

  it("offers no --linters-only, which a draft refuses, and blames the draft for paths that match nothing", async () => {
    const { graph, policy } = forbiddenChain(1);
    const noLayerFile: BoundaryPolicy = {
      ruleSets: policy.ruleSets.map((ruleSet) => ({
        ...ruleSet,
        layers: [{ name: "gone", paths: ["gone/**"], mayDependOn: [] }],
      })),
    };
    const noGraph = { getArchitectureReport: async () => Promise.resolve({ summary: {}, violations: {} } as never) };
    const runs = [
      await checkDraft(),
      await checkDraft(noGraph),
      await checkDraft(sessionOver({ files: [], edges: [] }, policy)),
      await checkDraft(sessionOver(graph, noLayerFile)),
      await checkDraft({
        ...allowedSession(),
        listLayerFilesMissingFromGraph: async () =>
          Promise.resolve([{ relPath: "layer0/x.ts" }, { relPath: "layer0/y.ts", collection: "docs" }]),
      }),
      await checkDraft({
        ...withMarkers(allowedSession(), marker({ degraded: { reason: "no git", remedy: "none" } })),
        isInGitRepository: () => false,
      }),
      await checkDraft({
        ...allowedSession(),
        findOutdatedGraph: async () => Promise.resolve({ languages: ["typescript"], command: "recompute it" }),
      }),
    ];

    for (const { code, out } of runs) {
      expect(code).toBe(2);
      expect(out()).not.toContain("--linters-only");
    }
    expect(runs[3].out()).toContain(`Correct the layers' paths in ${DRAFT}`);
  });
});
