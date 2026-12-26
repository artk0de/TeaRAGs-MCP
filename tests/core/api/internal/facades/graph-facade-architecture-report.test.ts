/**
 * GraphFacade#getArchitectureReport (bd tea-rags-mcp-94hd9): reads the graph
 * through the pool's READ handle — the daemon-proxied reader `find_cycles`
 * uses, never a direct DuckDB attach — and closes the handle afterwards.
 */
import { describe, expect, it, vi } from "vitest";

import type { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { GraphFacade } from "../../../../../src/core/api/internal/facades/graph-facade.js";
import type { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/index.js";

const registry = {
  findByName: vi.fn(() => null),
  findByPath: vi.fn(() => null),
  list: vi.fn(() => []),
} as unknown as CollectionRegistry;

function readerPool(graphDb: Record<string, unknown>) {
  const acquireReader = vi.fn().mockResolvedValue({ graphDb, symbolTable: {} });
  return { pool: { acquireReader, peek: vi.fn() } as unknown as GraphDbClientPool, acquireReader };
}

describe("GraphFacade#getArchitectureReport", () => {
  it("reads the file dependency graph through the pool reader of the resolved collection and closes it", async () => {
    const graphDb = {
      readFileDependencyGraph: vi.fn().mockResolvedValue({ files: [], edges: [] }),
      readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
      readTemporalCochangeGraph: vi.fn().mockResolvedValue({ meta: null, edges: [] }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const { pool, acquireReader } = readerPool(graphDb);
    const facade = new GraphFacade({
      pool,
      collectionRegistry: registry,
      resolveActiveCollection: async (name) => `${name}_v3` as never,
    });

    const report = await facade.getArchitectureReport({ collection: "code_x", pathPattern: "src/**" });

    expect(acquireReader).toHaveBeenCalledWith("code_x_v3");
    expect(graphDb.readFileDependencyGraph).toHaveBeenCalledTimes(1);
    expect(graphDb.close).toHaveBeenCalledTimes(1);
    expect(report.pathPattern).toBe("src/**");
    expect(report.summary.stableDependencies?.edgeCount).toBe(0);
  });

  it("reads a one-walked violation's import specifiers from the addressed collection (bd tea-rags-mcp-rbnkp)", async () => {
    const edge = {
      relPathA: "app/Editor.module.css",
      relPathB: "app/Editor.tsx",
      support: 10,
      confidenceAB: 1,
      confidenceBA: 1,
      lift: 8,
      lastCoChangeAt: 1_700_000_000,
      sampleCommits: ["c1"],
      structurallyLinked: false,
    };
    const graphDb = {
      readFileDependencyGraph: vi.fn().mockResolvedValue({
        files: [{ relPath: "app/Editor.tsx", language: "typescript", symbolCount: 1 }],
        edges: [],
      }),
      readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
      readTemporalCochangeGraph: vi.fn().mockResolvedValue({ meta: null, edges: [edge] }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const readImportSpecifiers = vi.fn().mockResolvedValue(new Map([["app/Editor.tsx", ["./Editor.module.css"]]]));
    const facade = new GraphFacade({
      pool: readerPool(graphDb).pool,
      collectionRegistry: registry,
      readImportSpecifiers,
    });

    const report = await facade.getArchitectureReport({ collection: "code_x" });

    expect(readImportSpecifiers).toHaveBeenCalledWith("code_x", ["app/Editor.tsx"]);
    expect(report.violations.silentCoupling).toBeUndefined();
    expect(report.summary.silentCoupling?.strongLinkedCount).toBe(1);
  });

  it("gates the zone of pain on commit counts read from the addressed collection (bd tea-rags-mcp-r8hme.14)", async () => {
    // `core/` — 6 concrete types, 6 dependents: A 0, I 0 → the zone of pain.
    const typeAbstractness = { abstractTypeCount: 0, concreteTypeCount: 3 };
    const files = [
      { relPath: "core/a.ts", language: "typescript", symbolCount: 1, typeAbstractness },
      { relPath: "core/b.ts", language: "typescript", symbolCount: 1, typeAbstractness },
    ];
    const edges = [];
    for (let i = 1; i <= 6; i++) {
      files.push({
        relPath: `app/c${i}.ts`,
        language: "typescript",
        symbolCount: 1,
        typeAbstractness: { abstractTypeCount: 1, concreteTypeCount: 0 },
      });
      edges.push({ sourceRelPath: `app/c${i}.ts`, targetRelPath: "core/a.ts", callWeight: 1 });
    }
    const graphDb = {
      readFileDependencyGraph: vi.fn().mockResolvedValue({ files, edges }),
      readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
      readTemporalCochangeGraph: vi.fn().mockResolvedValue({ meta: null, edges: [] }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const readFileCommitCounts = vi.fn().mockResolvedValue(new Map(files.map((f) => [f.relPath, 1])));
    const facade = new GraphFacade({
      pool: readerPool(graphDb).pool,
      collectionRegistry: registry,
      readFileCommitCounts,
    });

    const { summary } = await facade.getArchitectureReport({ collection: "code_x" });

    expect(readFileCommitCounts).toHaveBeenCalledWith("code_x");
    expect(summary.mainSequence).toMatchObject({ painCount: 0, excluded: { stableConcreteCalm: 1 } });
  });

  it("ranks violations by maintenance cost read from the addressed collection (bd tea-rags-mcp-r8hme.20)", async () => {
    const graphDb = {
      readFileDependencyGraph: vi.fn().mockResolvedValue({
        files: [
          { relPath: "app/a.ts", language: "typescript", symbolCount: 1 },
          { relPath: "lib/b.ts", language: "typescript", symbolCount: 1 },
        ],
        edges: [],
      }),
      readNonPublicMemberEdges: vi.fn().mockResolvedValue([
        {
          sourceSymbolId: "a",
          sourceRelPath: "app/a.ts",
          targetSymbolId: "B._hidden",
          targetRelPath: "lib/b.ts",
          targetShortName: "_hidden",
          targetVisibility: null,
          targetLanguage: "python",
          callExpression: "b._hidden()",
        },
      ]),
      readTemporalCochangeGraph: vi.fn().mockResolvedValue({ meta: null, edges: [] }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const readFileMaintenanceSignals = vi.fn().mockResolvedValue(
      new Map([
        ["app/a.ts", { commitCount: 9, bugFixRate: 30, ageDays: 2 }],
        ["lib/b.ts", { commitCount: 1, bugFixRate: 0, ageDays: 90 }],
      ]),
    );
    const facade = new GraphFacade({
      pool: readerPool(graphDb).pool,
      collectionRegistry: registry,
      readFileMaintenanceSignals,
    });

    const report = await facade.getArchitectureReport({ collection: "code_x" });

    expect(readFileMaintenanceSignals).toHaveBeenCalledWith("code_x");
    expect(report.violations.leakingAbstraction?.[0]?.maintenanceCost).toMatchObject({
      score: 0.5,
      hottestFile: { relPath: "app/a.ts", cost: 1 },
    });
  });

  it("drops test support read from the addressed collection's test imports (bd tea-rags-mcp-89k7k.35.3)", async () => {
    const graphDb = {
      readFileDependencyGraph: vi.fn().mockResolvedValue({
        files: [
          { relPath: "app/main.ts", language: "typescript", symbolCount: 1 },
          { relPath: "app/a.ts", language: "typescript", symbolCount: 1 },
          { relPath: "app/specs/a.spec.presets.ts", language: "typescript", symbolCount: 1 },
        ],
        edges: [
          { sourceRelPath: "app/main.ts", targetRelPath: "app/a.ts", callWeight: 1 },
          { sourceRelPath: "app/specs/a.spec.presets.ts", targetRelPath: "app/a.ts", callWeight: 1 },
        ],
      }),
      readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
      readTemporalCochangeGraph: vi.fn().mockResolvedValue({ meta: null, edges: [] }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const readIndexedFileImports = vi.fn().mockResolvedValue(
      new Map([
        ["app/specs/a.spec.ts", { isTest: true, specifiers: ["./a.spec.presets", "msw"] }],
        // Positive evidence (89k7k.35.3): the presets import a package only tests import.
        ["app/specs/a.spec.presets.ts", { isTest: false, specifiers: ["../a", "msw"] }],
      ]),
    );
    const facade = new GraphFacade({
      pool: readerPool(graphDb).pool,
      collectionRegistry: registry,
      readIndexedFileImports,
    });

    const { summary } = await facade.getArchitectureReport({ collection: "code_x" });

    expect(readIndexedFileImports).toHaveBeenCalledWith("code_x");
    expect(summary.testSupport).toMatchObject({ excludedFileCount: 1, excludedEdgeCount: 1 });
  });

  it("forwards the declared test dependencies of the addressed tree root into the test-support classification (bd tea-rags-mcp-89k7k.35.3)", async () => {
    const graphDb = {
      readFileDependencyGraph: vi.fn().mockResolvedValue({
        files: [
          { relPath: "app/main.ts", language: "typescript", symbolCount: 1 },
          { relPath: "app/a.ts", language: "typescript", symbolCount: 1 },
          { relPath: "app/helper.ts", language: "typescript", symbolCount: 1 },
        ],
        edges: [
          { sourceRelPath: "app/main.ts", targetRelPath: "app/a.ts", callWeight: 1 },
          { sourceRelPath: "app/helper.ts", targetRelPath: "app/a.ts", callWeight: 1 },
        ],
      }),
      readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
      readTemporalCochangeGraph: vi.fn().mockResolvedValue({ meta: null, edges: [] }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    // msw is imported by an imported production file, so only the manifest's
    // development-only declaration makes it test evidence for helper.ts.
    const readIndexedFileImports = vi.fn().mockResolvedValue(
      new Map([
        ["app/helper.test.ts", { isTest: true, specifiers: ["./helper", "msw"] }],
        ["app/helper.ts", { isTest: false, specifiers: ["msw"] }],
        ["app/a.ts", { isTest: false, specifiers: ["msw"] }],
      ]),
    );
    const readDeclaredTestDependencies = vi.fn(() => new Set(["msw"]));
    const rootedRegistry = {
      ...registry,
      get: vi.fn(() => ({ collectionName: "code_x", path: "/repo/root" })),
    } as unknown as CollectionRegistry;
    const facade = new GraphFacade({
      pool: readerPool(graphDb).pool,
      collectionRegistry: rootedRegistry,
      readIndexedFileImports,
      readDeclaredTestDependencies,
    });

    const { summary } = await facade.getArchitectureReport({ collection: "code_x" });

    expect(readDeclaredTestDependencies).toHaveBeenCalledWith("/repo/root");
    expect(summary.testSupport).toMatchObject({ excludedFileCount: 1 });
  });

  it("keeps an entry point only tests import in the report and the planned-edge graph when the tree declares its dependency for runtime (bd tea-rags-mcp-r8hme.55.2)", async () => {
    const graphDb = {
      readFileDependencyGraph: vi.fn().mockResolvedValue({
        files: [
          { relPath: "src/index.ts", language: "typescript", symbolCount: 1 },
          { relPath: "src/cli/run.ts", language: "typescript", symbolCount: 1 },
        ],
        edges: [{ sourceRelPath: "src/index.ts", targetRelPath: "src/cli/run.ts", callWeight: 1 }],
      }),
      readTypeNameRows: vi.fn().mockResolvedValue([]),
      readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
      readTemporalCochangeGraph: vi.fn().mockResolvedValue({ meta: null, edges: [] }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const readIndexedFileImports = vi.fn().mockResolvedValue(
      new Map([
        ["tests/index.test.ts", { isTest: true, specifiers: ["../src/index.js"] }],
        ["tests/cli/run.test.ts", { isTest: true, specifiers: ["../../src/cli/run.js", "yargs"] }],
        ["src/cli/run.ts", { isTest: false, specifiers: ["yargs"] }],
      ]),
    );
    const readDeclaredTestDependencies = vi.fn(() => ({ developmentOnly: [], runtime: ["yargs"] }));
    const rootedRegistry = {
      ...registry,
      get: vi.fn(() => ({ collectionName: "code_x", path: "/repo/root" })),
    } as unknown as CollectionRegistry;
    const facade = new GraphFacade({
      pool: readerPool(graphDb).pool,
      collectionRegistry: rootedRegistry,
      readIndexedFileImports,
      readDeclaredTestDependencies,
    });

    const { summary } = await facade.getArchitectureReport({ collection: "code_x" });
    const planned = await facade.judgePlannedArchitectureEdges({
      collection: "code_x",
      plannedEdges: [{ source: "src/index.ts", target: "src/cli/run.ts" }],
    });

    expect(readDeclaredTestDependencies).toHaveBeenCalledWith("/repo/root");
    expect(summary.testSupport).toMatchObject({ excludedFileCount: 0, testOnlyDependencyCount: 0 });
    expect(planned.plannedEdgeVerdicts[0].reason).not.toBe("nonProduction");
  });

  it("returns the empty report when the collection has no graph database", async () => {
    const pool = {
      acquireReader: vi.fn().mockRejectedValue(new Error("no such file")),
      hasDatabase: vi.fn().mockReturnValue(false),
    } as unknown as GraphDbClientPool;
    const facade = new GraphFacade({ pool, collectionRegistry: registry });

    const report = await facade.getArchitectureReport({ collection: "code_x" });

    expect(report.violations).toEqual({});
    expect(report.summary.stableDependencies?.edgeCount).toBe(0);
  });

  it("surfaces the failure when the graph database exists but cannot be read", async () => {
    const pool = {
      acquireReader: vi.fn().mockRejectedValue(new Error("lock held")),
      hasDatabase: vi.fn().mockReturnValue(true),
    } as unknown as GraphDbClientPool;
    const facade = new GraphFacade({ pool, collectionRegistry: registry });

    await expect(facade.getArchitectureReport({ collection: "code_x" })).rejects.toThrow(/lock held/);
  });
});

describe("GraphFacade#judgePlannedArchitectureEdges (bd tea-rags-mcp-xb669.2)", () => {
  it("judges planned edges over the addressed collection's indexed graph, reading nothing the detectors need", async () => {
    const graphDb = {
      readFileDependencyGraph: vi.fn().mockResolvedValue({ files: [], edges: [] }),
      readTypeNameRows: vi.fn().mockResolvedValue([]),
      readNonPublicMemberEdges: vi.fn(),
      readTemporalCochangeGraph: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const { pool, acquireReader } = readerPool(graphDb);
    const facade = new GraphFacade({ pool, collectionRegistry: registry });

    const response = await facade.judgePlannedArchitectureEdges({
      collection: "code_x",
      plannedEdges: [{ source: "src/a.ts", target: "src/b.ts" }],
    });

    expect(acquireReader).toHaveBeenCalledWith("code_x");
    expect(graphDb.readTemporalCochangeGraph).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      mode: "plannedEdges",
      detectorFamilies: "notRun",
      plannedEdgeVerdicts: [{ source: "src/a.ts", target: "src/b.ts", verdict: "UNJUDGED", reason: "newFile" }],
    });
  });

  it("rejects an over-cap request before any graph read", async () => {
    const { pool, acquireReader } = readerPool({});
    const facade = new GraphFacade({ pool, collectionRegistry: registry });
    const edge = { source: "src/a.ts", target: "src/b.ts" };

    await expect(
      facade.judgePlannedArchitectureEdges({
        collection: "code_x",
        plannedEdges: Array.from({ length: 51 }, () => edge),
      }),
    ).rejects.toThrow(/at most 50/);
    expect(acquireReader).not.toHaveBeenCalled();
  });
});

describe("GraphFacade#simulateArchitectureRestructure (bd tea-rags-mcp-r8hme.21)", () => {
  it("simulates over the addressed collection's graph and answers the restructure delta", async () => {
    const file = (relPath: string) => ({ relPath, language: "typescript", symbolCount: 1 });
    const graphDb = {
      readFileDependencyGraph: vi.fn().mockResolvedValue({
        files: [file("src/a/x.ts"), file("src/b/y.ts")],
        edges: [{ sourceRelPath: "src/a/x.ts", targetRelPath: "src/b/y.ts", callWeight: 1 }],
      }),
      readTypeNameRows: vi.fn().mockResolvedValue([]),
      readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
      readTemporalCochangeGraph: vi.fn().mockResolvedValue({ meta: null, edges: [] }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const { pool, acquireReader } = readerPool(graphDb);
    const readFileMaintenanceSignals = vi.fn().mockResolvedValue(new Map());
    const facade = new GraphFacade({ pool, collectionRegistry: registry, readFileMaintenanceSignals });

    const response = await facade.simulateArchitectureRestructure({
      collection: "code_x",
      restructure: [{ move: { files: ["src/b/y.ts"], toComponent: "src/a" } }],
    });

    expect(acquireReader).toHaveBeenCalledWith("code_x");
    expect(response).toMatchObject({
      mode: "restructure",
      hypothesis: [{ op: "move", relabelledFiles: 1, components: ["src/a"] }],
      delta: { introducedCount: expect.any(Number), resolvedCount: expect.any(Number) },
    });
  });

  it("rejects an over-cap request before any graph read", async () => {
    const { pool, acquireReader } = readerPool({});
    const facade = new GraphFacade({ pool, collectionRegistry: registry });
    const move = { move: { files: ["src/a.ts"], toComponent: "src/b" } };

    await expect(
      facade.simulateArchitectureRestructure({
        collection: "code_x",
        restructure: Array.from({ length: 21 }, () => move),
      }),
    ).rejects.toThrow(/at most 20/);
    expect(acquireReader).not.toHaveBeenCalled();
  });
});

describe("GraphFacade#planArchitectureRestructure (bd tea-rags-mcp-cm9gt.2)", () => {
  it("plans over the addressed collection's graph, reading blast radius from the graph's file metrics", async () => {
    const file = (relPath: string) => ({ relPath, language: "typescript", symbolCount: 1 });
    const graphDb = {
      readFileDependencyGraph: vi.fn().mockResolvedValue({
        files: [file("src/a/x.ts"), file("src/b/y.ts")],
        edges: [{ sourceRelPath: "src/a/x.ts", targetRelPath: "src/b/y.ts", callWeight: 1 }],
      }),
      readTypeNameRows: vi.fn().mockResolvedValue([]),
      readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
      readTemporalCochangeGraph: vi.fn().mockResolvedValue({ meta: null, edges: [] }),
      getFileMetricsBulk: vi.fn().mockResolvedValue(
        new Map([
          ["src/a/x.ts", { fanIn: 0, fanOut: 1, transitiveImpact: 3 }],
          ["src/b/y.ts", { fanIn: 1, fanOut: 0, transitiveImpact: 4 }],
        ]),
      ),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const { pool, acquireReader } = readerPool(graphDb);
    const facade = new GraphFacade({ pool, collectionRegistry: registry });

    const response = await facade.planArchitectureRestructure({
      collection: "code_x",
      restructurePlan: {
        candidates: [{ id: "cut", ops: [{ removeEdge: { from: "src/a/x.ts", to: "src/b/y.ts" } }] }],
        includeReportCandidates: false,
      },
    });

    expect(acquireReader).toHaveBeenCalledWith("code_x");
    expect(graphDb.getFileMetricsBulk).toHaveBeenCalledWith(["src/a/x.ts", "src/b/y.ts"]);
    expect(response.mode).toBe("restructurePlan");
    const listed = [...response.steps, ...response.unselected];
    expect(listed.map((entry) => entry.candidateId)).toEqual(["cut"]);
    expect(response.timing.judgeCount).toBeGreaterThanOrEqual(2);
  });

  it("rejects a plan riding with restructure before any graph read", async () => {
    const { pool, acquireReader } = readerPool({});
    const facade = new GraphFacade({ pool, collectionRegistry: registry });
    const move = { move: { files: ["src/a.ts"], toComponent: "src/b" } };

    await expect(
      facade.planArchitectureRestructure({
        collection: "code_x",
        restructure: [move],
        restructurePlan: { candidates: [{ id: "c", ops: [move] }] },
      }),
    ).rejects.toThrow(/drop restructure/);
    expect(acquireReader).not.toHaveBeenCalled();
  });
});
