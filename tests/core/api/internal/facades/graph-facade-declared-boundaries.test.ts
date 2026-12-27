/**
 * Declared boundaries behind `GraphFacade` (bd tea-rags-mcp-r8hme.55.6): the
 * report's `declaredBoundaries` detector, what the answer says when the yml is
 * absent or invalid, and which working tree's yml judges a call.
 */
import { describe, expect, it, vi } from "vitest";

import {
  DEV_ONLY_PACKAGE,
  devOnlyChainGraph,
  devOnlyChainPolicy,
  readDevOnlyChainImports,
} from "../../../__helpers__/dev-only-chain-fixture.js";
import { createGitWorkingTreeFixture } from "../../../__helpers__/git-working-tree-fixture.js";
import type { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { GraphFacade, type GraphFacadeDeps } from "../../../../../src/core/api/internal/facades/graph-facade.js";
import type { BoundaryPolicy, BoundaryPolicyRead } from "../../../../../src/core/contracts/types/boundary-policy.js";
import type { FileDependencyGraph, TemporalCochangeGraph } from "../../../../../src/core/contracts/types/codegraph.js";
import type { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/index.js";

const ROOT = "/repo/root";
const YML = ".tea-rags/boundaries.yml";

function registryAt(path: string | undefined): CollectionRegistry {
  const entry = path === undefined ? null : { collectionName: "code_x", name: "x", path };
  return {
    findByName: vi.fn((name: string) => (name === "x" ? entry : null)),
    findByPath: vi.fn(() => null),
    list: vi.fn(() => (entry ? [entry] : [])),
    get: vi.fn(() => entry),
  } as unknown as CollectionRegistry;
}

/**
 * `core` and `lib` depend on each other, six `app` files on `core`. `core` →
 * `lib` is forbidden below, by one runtime import and one type-only import.
 */
function layeredGraph(): FileDependencyGraph {
  const file = (relPath: string) => ({ relPath, language: "typescript", symbolCount: 1 });
  const files = [file("core/a.ts"), file("core/b.ts"), file("vendor/v.ts")];
  const edges: FileDependencyGraph["edges"] = [
    { sourceRelPath: "core/a.ts", targetRelPath: "lib/f1.ts", callWeight: 2, importText: "../lib/f1.js" },
    {
      sourceRelPath: "core/b.ts",
      targetRelPath: "lib/f2.ts",
      callWeight: 0,
      importText: "../lib/f2.js",
      typeOnly: true,
    },
    { sourceRelPath: "lib/f5.ts", targetRelPath: "core/a.ts", callWeight: 1, importText: "../core/a.js" },
  ];
  for (let i = 1; i <= 6; i++) {
    files.push(file(`app/c${i}.ts`));
    edges.push({
      sourceRelPath: `app/c${i}.ts`,
      targetRelPath: "core/b.ts",
      callWeight: 1,
      importText: "../core/b.js",
    });
  }
  for (let i = 1; i <= 5; i++) {
    files.push(file(`lib/f${i}.ts`));
    edges.push({ sourceRelPath: `lib/f${i}.ts`, targetRelPath: "vendor/v.ts", callWeight: 1, importText: "vendor" });
  }
  return { files, edges };
}

const NO_COCHANGE: TemporalCochangeGraph = { meta: null, edges: [] };

function facadeOver(
  deps: Partial<GraphFacadeDeps> = {},
  options: { graph?: FileDependencyGraph; cochange?: TemporalCochangeGraph; root?: string | null } = {},
): GraphFacade {
  const graphDb = {
    readFileDependencyGraph: vi.fn().mockResolvedValue(options.graph ?? layeredGraph()),
    readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
    readTemporalCochangeGraph: vi.fn().mockResolvedValue(options.cochange ?? NO_COCHANGE),
    readTypeNameRows: vi.fn().mockResolvedValue([]),
    listFileContentHashes: vi
      .fn()
      .mockResolvedValue(
        (options.graph ?? layeredGraph()).files.map(({ relPath }) => ({ relPath, contentHash: null })),
      ),
    close: vi.fn().mockResolvedValue(undefined),
  };
  return new GraphFacade({
    pool: { acquireReader: vi.fn().mockResolvedValue({ graphDb, symbolTable: {} }) } as unknown as GraphDbClientPool,
    collectionRegistry: registryAt(options.root === null ? undefined : (options.root ?? ROOT)),
    ...deps,
  });
}

const absent = (): BoundaryPolicyRead => ({ state: "absent" });

/** The response's exact text; only the random report id is masked. */
function responseText(response: object, reportId?: string): string {
  const text = JSON.stringify(response, null, 1);
  return reportId === undefined ? text : text.replaceAll(reportId, "<id>");
}

describe("GraphFacade without a boundaries.yml", () => {
  // Both snapshots were written by the code before declared boundaries existed.
  it("answers the report byte for byte as before the detector existed", async () => {
    const report = await facadeOver({ readBoundaryPolicy: absent }).getArchitectureReport({ collection: "code_x" });

    await expect(responseText(report, report.reportId)).toMatchFileSnapshot(
      "./__snapshots__/architecture-report-undeclared.txt",
    );
  });

  it("answers planned edges byte for byte as before the detector existed", async () => {
    const planned = await facadeOver({ readBoundaryPolicy: absent }).judgePlannedArchitectureEdges({
      collection: "code_x",
      plannedEdges: [{ source: "core/a.ts", target: "lib/new.ts" }],
    });

    expect(responseText(planned)).toMatchInlineSnapshot(`
      "{
       "mode": "plannedEdges",
       "detectorFamilies": "notRun",
       "plannedEdgeVerdicts": [
        {
         "source": "core/a.ts",
         "target": "lib/new.ts",
         "verdict": "UNJUDGED",
         "reason": "newFile"
        }
       ]
      }"
    `);
  });
});

const POLICY: BoundaryPolicy = {
  ruleSets: [
    {
      source: YML,
      layers: [
        { name: "app", paths: ["app/**"], mayDependOn: [{ layer: "core" }] },
        { name: "core", paths: ["core/**"], mayDependOn: [] },
        { name: "lib", paths: ["lib/**"], mayDependOn: [{ layer: "core" }] },
      ],
      exceptions: [],
    },
  ],
};
const declared =
  (policy: BoundaryPolicy = POLICY) =>
  (): BoundaryPolicyRead => ({ state: "declared", policy });

/** {@link POLICY} with its one rule set changed. */
function policyWith(change: Partial<BoundaryPolicy["ruleSets"][number]>): BoundaryPolicy {
  return { ruleSets: [{ ...POLICY.ruleSets[0], ...change }] };
}

/** Each pair co-changing eight times beside solo changes of other files — far beyond what chance gives any pair. */
function cochangeOf(...pairs: (readonly [string, string])[]): TemporalCochangeGraph {
  const bundles: (readonly string[])[] = pairs.flatMap((pair) => Array.from({ length: 8 }, () => pair));
  for (const solo of ["vendor/v.ts", "app/c1.ts", "lib/f3.ts", "lib/f4.ts"]) {
    for (let i = 0; i < 10; i++) bundles.push([solo]);
  }
  return {
    meta: {
      headSha: "abc",
      windowMonths: 6,
      maxFilesPerCommit: 50,
      minSupport: 3,
      admittedCommitCount: bundles.length,
      skippedCommitCount: 0,
      builtAt: 1_700_000_000,
      burstWindowSeconds: null,
      burstWindowMethod: null,
    } as unknown as TemporalCochangeGraph["meta"],
    edges: [],
    bundles: new Map(bundles.map((files, id) => [id, files])),
  };
}

describe("GraphFacade#getArchitectureReport with a declared boundaries.yml", () => {
  it("lists a violation per layer pair with its file edges, and never the graph's typeOnly mark", async () => {
    const report = await facadeOver({ readBoundaryPolicy: declared() }).getArchitectureReport({ collection: "code_x" });

    expect(report.violations.declaredBoundaries).toEqual([
      {
        kind: "forbidden",
        ruleSource: YML,
        sourceLayer: "core",
        targetLayer: "lib",
        evidence: {
          fileEdgeCount: 2,
          fileEdges: [
            { sourceRelPath: "core/a.ts", targetRelPath: "lib/f1.ts", callWeight: 2, importText: "../lib/f1.js" },
            { sourceRelPath: "core/b.ts", targetRelPath: "lib/f2.ts", callWeight: 0, importText: "../lib/f2.js" },
          ],
        },
      },
    ]);
    expect(report.summary.declaredBoundaries).toEqual({
      built: true,
      layerCount: 3,
      judgedEdgeCount: 9,
      violationCount: 1,
      exceptedEdgeCount: 0,
      exceptedEdges: [],
      staleExceptionCount: 0,
      staleExceptions: [],
      unusedPermissionCount: 0,
      unusedPermissions: [],
      permissionCycleCount: 0,
      permissionCycles: [],
      unassigned: {
        fileCount: 1,
        topDirectoriesCount: 1,
        topDirectories: [{ directory: "vendor", fileCount: 1 }],
      },
      notJudged: { withoutImportText: {}, modelOrigin: 0 },
      languages: { judged: ["typescript"], notJudged: [] },
    });
    expect(JSON.stringify(report)).not.toContain('typeOnly"');
  });

  it("tells a runtime edge from a type-only one, and lists an excepted edge without the mark", async () => {
    const [app, , lib] = POLICY.ruleSets[0].layers;
    const policy = policyWith({
      layers: [app, { name: "core", paths: ["core/**"], mayDependOn: [{ layer: "lib", typeOnly: true }] }, lib],
      exceptions: [{ from: "lib/**", to: "core/a.ts", reason: "never needed" }],
    });
    const typeOnly = await facadeOver({ readBoundaryPolicy: declared(policy) }).getArchitectureReport({
      collection: "code_x",
    });

    expect(typeOnly.violations.declaredBoundaries).toMatchObject([
      { kind: "typeOnlyBreach", evidence: { fileEdgeCount: 1, fileEdges: [{ sourceRelPath: "core/a.ts" }] } },
    ]);
    expect(typeOnly.summary.declaredBoundaries).toMatchObject({
      staleExceptions: [{ ruleSource: YML, reason: "never needed" }],
      permissionCycles: [{ ruleSource: YML, layers: ["core", "lib"] }],
    });

    const excepted = await facadeOver({
      readBoundaryPolicy: declared(
        policyWith({ exceptions: [{ from: "core/b.ts", to: "lib/**", reason: "until the split" }] }),
      ),
    }).getArchitectureReport({ collection: "code_x" });
    expect(excepted.summary.declaredBoundaries).toMatchObject({
      exceptedEdges: [{ edge: { sourceRelPath: "core/b.ts", targetRelPath: "lib/f2.ts" }, reason: "until the split" }],
    });
    expect(JSON.stringify(excepted)).not.toContain('typeOnly"');
  });

  it("grades a violation by its own file edges and prices it by the files on them", async () => {
    const readFileMaintenanceSignals = vi
      .fn()
      .mockResolvedValue(
        new Map(
          layeredGraph().files.map(({ relPath }) => [
            relPath,
            { commitCount: relPath === "core/a.ts" ? 9 : 1, bugFixRate: 0, ageDays: 30 },
          ]),
        ),
      );
    const report = await facadeOver(
      { readBoundaryPolicy: declared(), readFileMaintenanceSignals },
      { cochange: cochangeOf(["core/a.ts", "lib/f1.ts"]) },
    ).getArchitectureReport({ collection: "code_x", detectors: ["declaredBoundaries"] });

    const [violation] = report.violations.declaredBoundaries ?? [];
    expect(violation.tier).toMatch(/^(active|critical)$/);
    expect(violation.tierEvidence).toMatchObject({
      admittedCarrierPairCount: 1,
      carrierPairCount: 2,
      admittedCarrierPairs: [{ sourceRelPath: "core/a.ts", targetRelPath: "lib/f1.ts" }],
    });
    expect(violation.maintenanceCost).toMatchObject({ hottestFile: { relPath: "core/a.ts" } });
    const tiers = report.summary.impactTiers;
    expect(tiers.built && tiers.byDetector.declaredBoundaries).toMatchObject({ structural: 0 });
  });

  it("cuts every list at limit with the total beside it", async () => {
    const report = await facadeOver({
      readBoundaryPolicy: declared(
        policyWith({
          layers: [
            { name: "core", paths: ["core/**"], mayDependOn: [{ layer: "gone" }, { layer: "lost" }] },
            { name: "gone", paths: ["gone/**"], mayDependOn: [{ layer: "core" }] },
            { name: "lost", paths: ["lost/**"], mayDependOn: [{ layer: "odd" }] },
            { name: "odd", paths: ["odd/**"], mayDependOn: [{ layer: "lost" }] },
            { name: "lib", paths: ["lib/**"], mayDependOn: [] },
          ],
          exceptions: [
            { from: "core/**", to: "lib/**", reason: "legacy" },
            { from: "gone/**", to: "lib/**", reason: "stale one" },
            { from: "lost/**", to: "lib/**", reason: "stale two" },
          ],
        }),
      ),
    }).getArchitectureReport({ collection: "code_x", limit: 1 });

    expect(report.summary.declaredBoundaries).toMatchObject({
      exceptedEdgeCount: 2,
      exceptedEdges: [{ reason: "legacy" }],
      staleExceptionCount: 2,
      staleExceptions: [{ reason: "stale one" }],
      unusedPermissionCount: 5,
      unusedPermissions: [{ layer: "core", permission: "gone" }],
      permissionCycleCount: 2,
      permissionCycles: [{ ruleSource: YML }],
      // app holds six unowned files, vendor one.
      unassigned: { fileCount: 7, topDirectoriesCount: 2, topDirectories: [{ directory: "app", fileCount: 6 }] },
    });
  });

  it("scopes violations by pathPattern and says how many forbidden edges that left out", async () => {
    const report = await facadeOver({ readBoundaryPolicy: declared() }).getArchitectureReport({
      collection: "code_x",
      pathPattern: "core/a.ts",
    });

    expect(report.violations.declaredBoundaries).toMatchObject([{ evidence: { fileEdgeCount: 1 } }]);
    expect(report.summary.declaredBoundaries).toMatchObject({ violationCount: 1, outOfScopeForbiddenEdgeCount: 1 });
  });

  it("judges the whole graph in domain mode, so the declaration's upkeep is not the domain's alone", async () => {
    const report = await facadeOver({
      readBoundaryPolicy: declared(policyWith({ exceptions: [{ from: "core/**", to: "lib/**", reason: "legacy" }] })),
    }).getArchitectureReport({ collection: "code_x", domain: "app" });

    expect(report.summary.declaredBoundaries).toMatchObject({
      judgedEdgeCount: 9,
      exceptedEdgeCount: 2,
      staleExceptionCount: 0,
      unusedPermissionCount: 0,
    });
  });

  // `core` → `lib` is the graph's one forbidden pair, over two file edges.
  it.each<[string, { domain: string; pathPattern?: string }, number, number]>([
    ["lists a forbidden edge that leaves the domain", { domain: "core" }, 2, 0],
    ["only counts a forbidden edge that enters the domain", { domain: "lib" }, 0, 2],
    ["only counts a forbidden edge between two other domains", { domain: "app" }, 0, 2],
    ["lists a source the domain and pathPattern both hold", { domain: "core", pathPattern: "core/a.ts" }, 1, 1],
    ["drops a pathPattern source outside the domain", { domain: "lib", pathPattern: "core/a.ts" }, 0, 2],
  ])("%s", async (_name, scope, listed, outOfScope) => {
    const report = await facadeOver({ readBoundaryPolicy: declared() }).getArchitectureReport({
      collection: "code_x",
      ...scope,
    });

    expect(report.violations.declaredBoundaries ?? []).toMatchObject(
      listed === 0 ? [] : [{ evidence: { fileEdgeCount: listed } }],
    );
    expect(report.summary.declaredBoundaries).toMatchObject({
      violationCount: listed === 0 ? 0 : 1,
      outOfScopeForbiddenEdgeCount: outOfScope,
    });
  });

  it.each([6, 14])("counts all %i unowned directories when the view lists only some", async (directoryCount) => {
    const graph: FileDependencyGraph = {
      files: Array.from({ length: directoryCount }, (_, i) => ({
        relPath: `dir${i}/a.ts`,
        language: "typescript",
        symbolCount: 1,
      })),
      edges: [],
    };

    const report = await facadeOver({ readBoundaryPolicy: declared() }, { graph }).getArchitectureReport({
      collection: "code_x",
    });

    const block = report.summary.declaredBoundaries;
    const unassigned = block?.built ? block.unassigned : undefined;
    expect(unassigned?.topDirectories).toHaveLength(3);
    expect(unassigned).toEqual({
      fileCount: directoryCount,
      topDirectoriesCount: directoryCount,
      topDirectories: unassigned?.topDirectories,
    });
    expect(report.next).toContainEqual(
      expect.objectContaining({ args: expect.objectContaining({ detectors: ["declaredBoundaries"] }) }),
    );
  });

  it("leaves layer pairs out of a knot's findings and keeps the summary", async () => {
    const report = await facadeOver({ readBoundaryPolicy: declared() }).getArchitectureReport({
      collection: "code_x",
      knotOf: "core",
    });

    expect(report.violations.declaredBoundaries).toBeUndefined();
    expect(report.summary.declaredBoundaries).toMatchObject({ built: true, violationCount: 1 });
  });

  it("hands the lookup the addressed linked worktree's root, not the registered checkout's", async () => {
    const fixture = createGitWorkingTreeFixture([{ addWorktree: "feature" }]);
    try {
      const readBoundaryPolicy = vi.fn((root: string) =>
        root === fixture.seeded.worktrees.feature ? declared()() : absent(),
      );
      const facade = facadeOver({ readBoundaryPolicy }, { root: fixture.mainRoot });

      const inWorktree = await facade.getArchitectureReport({ project: "x", path: fixture.seeded.worktrees.feature });
      const inMain = await facade.getArchitectureReport({ project: "x", path: fixture.mainRoot });

      expect(readBoundaryPolicy.mock.calls).toEqual([[fixture.seeded.worktrees.feature], [fixture.mainRoot]]);
      expect(inWorktree.violations.declaredBoundaries).toHaveLength(1);
      expect(inMain.violations.declaredBoundaries).toBeUndefined();
    } finally {
      fixture.cleanup();
    }
  });
});

describe("GraphFacade#getArchitectureReport when boundaries cannot be judged", () => {
  const invalid = (): BoundaryPolicyRead => ({ state: "invalid", message: `${YML}: layers: unknown layer "cor"` });

  it("answers an invalid yml with its message and leaves every other detector as it was", async () => {
    const plain = await facadeOver().getArchitectureReport({ collection: "code_x" });
    const report = await facadeOver({ readBoundaryPolicy: invalid }).getArchitectureReport({ collection: "code_x" });

    const { declaredBoundaries, ...otherSummaries } = report.summary;
    expect(declaredBoundaries).toEqual({ built: false, reason: `${YML}: layers: unknown layer "cor"` });
    expect(otherSummaries).toEqual(plain.summary);
    expect(report.violations).toEqual(plain.violations);
  });

  it("says that nothing is declared when the detector is asked for by name", async () => {
    const report = await facadeOver({ readBoundaryPolicy: absent }).getArchitectureReport({
      collection: "code_x",
      detectors: ["declaredBoundaries"],
    });

    expect(report.summary.declaredBoundaries).toMatchObject({
      built: false,
      reason: expect.stringMatching(/nothing is declared/),
    });
  });

  it("does not claim that nothing is declared when the tree's root is unknown", async () => {
    const readBoundaryPolicy = vi.fn(absent);
    const report = await facadeOver({ readBoundaryPolicy }, { root: null }).getArchitectureReport({
      collection: "code_x",
      detectors: ["declaredBoundaries"],
    });

    expect(readBoundaryPolicy).not.toHaveBeenCalled();
    expect(report.summary.declaredBoundaries).toMatchObject({
      built: false,
      reason: expect.stringMatching(/could not be read/),
    });
  });

  it("says so when boundaries are declared but the collection has no graph", async () => {
    const pool = {
      acquireReader: vi.fn().mockRejectedValue(new Error("no such file")),
      hasDatabase: vi.fn().mockReturnValue(false),
    } as unknown as GraphDbClientPool;
    const report = await facadeOver({ readBoundaryPolicy: declared(), pool }).getArchitectureReport({
      collection: "code_x",
    });

    expect(report.summary.declaredBoundaries).toMatchObject({
      built: false,
      reason: expect.stringMatching(/codegraph/),
    });
  });

  /** Judge under `before`, then page the held report after the yml became `after`. */
  async function pageAcross(before: BoundaryPolicyRead, after: BoundaryPolicyRead) {
    let read = before;
    const facade = facadeOver({ readBoundaryPolicy: () => read });
    const { reportId } = await facade.getArchitectureReport({ collection: "code_x" });
    read = after;
    return {
      paged: await facade.getArchitectureReport({ collection: "code_x", reportId }),
      fresh: await facade.getArchitectureReport({ collection: "code_x" }),
    };
  }

  it("serves a held report while the declaration stands", async () => {
    const { paged } = await pageAcross(declared()(), declared()());

    expect(paged.empty).toBeUndefined();
    expect(paged.violations.declaredBoundaries).toHaveLength(1);
  });

  it.each<[string, BoundaryPolicyRead, BoundaryPolicyRead, object | undefined]>([
    [
      "edited",
      declared()(),
      declared(policyWith({ exceptions: [{ from: "core/**", to: "lib/**", reason: "ok" }] }))(),
      { built: true, violationCount: 0 },
    ],
    ["fixed", invalid(), declared()(), { built: true, violationCount: 1 }],
    ["deleted", declared()(), absent(), undefined],
  ])("refuses a held report once the yml is %s, and a fresh call answers for the new one", async (...row) => {
    const [, before, after, expected] = row;
    const { paged, fresh } = await pageAcross(before, after);

    expect(paged.empty?.reason).toBe("reportStale");
    if (expected) expect(fresh.summary.declaredBoundaries).toMatchObject(expected);
    else expect(fresh.summary).not.toHaveProperty("declaredBoundaries");
  });

  it("drops an invalid yml's message from a held report once the yml is gone", async () => {
    const { paged } = await pageAcross(invalid(), absent());

    expect(paged.summary).not.toHaveProperty("declaredBoundaries");
  });
});

describe("GraphFacade#judgePlannedArchitectureEdges with a declared boundaries.yml", () => {
  const plan = async (facade: GraphFacade, ...pairs: (readonly [string, string])[]) =>
    facade.judgePlannedArchitectureEdges({
      collection: "code_x",
      plannedEdges: pairs.map(([source, target]) => ({ source, target })),
    });

  it("judges files that do not exist yet, beside the norms verdict that cannot", async () => {
    const { plannedEdgeVerdicts } = await plan(
      facadeOver({ readBoundaryPolicy: declared() }),
      ["core/new.ts", "lib/newer.ts"],
      ["./app/new.ts", "core/new.ts"],
      ["app/new.ts", "tools/x.ts"],
    );

    expect(plannedEdgeVerdicts).toEqual([
      {
        source: "core/new.ts",
        target: "lib/newer.ts",
        verdict: "UNJUDGED",
        reason: "newFile",
        boundary: {
          verdict: "forbidden",
          breach: "forbidden",
          sourceLayer: "core",
          targetLayer: "lib",
          ruleSource: YML,
        },
      },
      expect.objectContaining({ source: "app/new.ts", boundary: { verdict: "allowed" } }),
      expect.objectContaining({ boundary: { verdict: "unassigned", reason: "no layer owns tools/x.ts" } }),
    ]);
  });

  it("answers allowedTypeOnly for a type-only permission, and names an exception's reason", async () => {
    const policy = policyWith({
      layers: [
        { name: "app", paths: ["app/**"], mayDependOn: [] },
        { name: "core", paths: ["core/**"], mayDependOn: [{ layer: "lib", typeOnly: true }] },
        { name: "lib", paths: ["lib/**"], mayDependOn: [] },
      ],
      exceptions: [{ from: "app/**", to: "lib/**", reason: "until the split" }],
    });
    const { plannedEdgeVerdicts } = await plan(
      facadeOver({ readBoundaryPolicy: declared(policy) }),
      ["core/new.ts", "lib/new.ts"],
      ["app/new.ts", "lib/new.ts"],
    );

    expect(plannedEdgeVerdicts.map(({ boundary }) => boundary)).toEqual([
      { verdict: "allowedTypeOnly", sourceLayer: "core", targetLayer: "lib", ruleSource: YML },
      { verdict: "excepted", sourceLayer: "app", targetLayer: "lib", ruleSource: YML, reason: "until the split" },
    ]);
  });

  it("names the rule set that gave the verdict when several apply", async () => {
    const domainYml = "core/.tea-rags/boundaries.yml";
    const policy: BoundaryPolicy = {
      ruleSets: [
        ...POLICY.ruleSets,
        {
          source: domainYml,
          root: "core",
          layers: [
            { name: "ports", paths: ["core/ports/**"], mayDependOn: [] },
            { name: "rules", paths: ["core/rules/**"], mayDependOn: [{ layer: "ports" }] },
          ],
          exceptions: [],
        },
      ],
    };
    const { plannedEdgeVerdicts } = await plan(
      facadeOver({ readBoundaryPolicy: declared(policy) }),
      ["core/ports/p.ts", "core/rules/r.ts"],
      ["core/ports/p.ts", "lib/l.ts"],
    );

    expect(plannedEdgeVerdicts.map(({ boundary }) => boundary)).toMatchObject([
      { verdict: "forbidden", ruleSource: domainYml, sourceLayer: "ports", targetLayer: "rules" },
      { verdict: "forbidden", ruleSource: YML, sourceLayer: "core", targetLayer: "lib" },
    ]);
  });

  it("judges by path alone when the collection has no graph", async () => {
    const pool = {
      acquireReader: vi.fn().mockRejectedValue(new Error("no such file")),
      hasDatabase: vi.fn().mockReturnValue(false),
    } as unknown as GraphDbClientPool;
    const { plannedEdgeVerdicts } = await plan(facadeOver({ readBoundaryPolicy: declared(), pool }), [
      "core/a.ts",
      "lib/f1.ts",
    ]);

    expect(plannedEdgeVerdicts).toMatchObject([{ reason: "noCodegraph", boundary: { verdict: "forbidden" } }]);
  });

  it("states an invalid yml once for the whole answer and still gives the norms verdicts", async () => {
    const message = `${YML}: layers: unknown layer "cor"`;
    const edge = ["core/a.ts", "lib/f1.ts"] as const;
    const plain = await plan(facadeOver(), edge);
    const planned = await plan(facadeOver({ readBoundaryPolicy: () => ({ state: "invalid", message }) }), edge);

    expect(planned).toEqual({ ...plain, declaredBoundaries: { built: false, reason: message } });
  });

  it("judges a linked worktree's planned edges by its own yml", async () => {
    const fixture = createGitWorkingTreeFixture([{ addWorktree: "feature" }]);
    try {
      const { feature } = fixture.seeded.worktrees;
      const facade = facadeOver(
        { readBoundaryPolicy: (root) => (root === feature ? declared()() : absent()) },
        { root: fixture.mainRoot },
      );
      const planned = async (path: string) =>
        facade.judgePlannedArchitectureEdges({
          project: "x",
          path,
          plannedEdges: [{ source: "core/new.ts", target: "lib/new.ts" }],
        });

      expect((await planned(feature)).plannedEdgeVerdicts[0].boundary).toMatchObject({ verdict: "forbidden" });
      expect((await planned(fixture.mainRoot)).plannedEdgeVerdicts[0]).not.toHaveProperty("boundary");
    } finally {
      fixture.cleanup();
    }
  });
});

describe("GraphFacade reads for `boundaries check`", () => {
  const policy: BoundaryPolicy = {
    ruleSets: [{ source: YML, layers: [{ name: "core", paths: ["core/**"], mayDependOn: [] }], exceptions: [] }],
  };
  const readBoundaryPolicy = (): BoundaryPolicyRead => ({ state: "declared", policy });
  const declarations = [
    { name: "carved", type: "code", include: ["core/carved/**"], exclude: [] },
    { name: "docs", type: "docs", include: ["**/*.md"], exclude: [] },
    { name: "elsewhere", type: "code", include: ["tools/**"], exclude: [] },
  ] as never;
  /** The files the graph records are `layeredGraph`'s; the walk finds these besides. */
  const missing = [
    { relPath: "core/carved/a.ts" },
    { relPath: "core/carved/b.ts" },
    { relPath: "core/late.ts" },
    { relPath: "core/broken.ts", failure: "EACCES" },
    { relPath: "core/README.md" },
    { relPath: "core/__tests__/x.test.ts" },
    { relPath: "tools/t.ts" },
  ];
  const carvedOver = (deps: Partial<GraphFacadeDeps>) =>
    facadeOver({ readBoundaryPolicy, canHaveFileEdges: (path) => path.endsWith(".ts"), ...deps });

  it("names the layer-owned source files its graph lacks, with what is known of why (C1)", async () => {
    const facade = carvedOver({ readDeclaredChildCollections: () => declarations });

    await expect(facade.listLayerFilesMissingFromGraph({ collection: "code_x" }, async () => missing)).resolves.toEqual(
      [
        { relPath: "core/carved/a.ts", collection: "carved" },
        { relPath: "core/carved/b.ts", collection: "carved" },
        { relPath: "core/late.ts" },
        { relPath: "core/broken.ts", failure: "EACCES" },
      ],
    );
  });

  it("names them for a project without sub-collections too, asking by the files the graph records", async () => {
    const listMissing = vi.fn(async () => [{ relPath: "core/late.ts" }]);
    const facade = carvedOver({ readDeclaredChildCollections: () => [] });

    await expect(facade.listLayerFilesMissingFromGraph({ collection: "code_x" }, listMissing)).resolves.toEqual([
      { relPath: "core/late.ts" },
    ]);
    const recorded = new Set(layeredGraph().files.map(({ relPath }) => relPath));
    expect(listMissing).toHaveBeenCalledExactlyOnceWith("code_x", recorded);
  });

  it("does not walk the tree without a valid declaration", async () => {
    const listMissing = vi.fn(async () => missing);
    const facade = carvedOver({ readBoundaryPolicy: absent });

    await expect(facade.listLayerFilesMissingFromGraph({ collection: "code_x" }, listMissing)).resolves.toEqual([]);
    expect(listMissing).not.toHaveBeenCalled();
  });

  const changed = (changedCodePaths: string[] | undefined) =>
    ({
      view: async () => ({ marker: {}, ...(changedCodePaths ? { changedCodePaths } : {}) }),
    }) as unknown as NonNullable<GraphFacadeDeps["workingTreeOverlay"]>;

  it("lists only changed files of languages that can have file edges (B5)", async () => {
    const facade = carvedOver({ workingTreeOverlay: changed(["core/a.ts", "README.md"]) });

    await expect(facade.listChangedCodeFiles({ collection: "code_x" })).resolves.toEqual(["core/a.ts"]);
  });

  it("answers undefined, not an empty list, when the tree could not be measured (B8)", async () => {
    const facade = carvedOver({ workingTreeOverlay: changed(undefined) });

    await expect(facade.listChangedCodeFiles({ collection: "code_x" })).resolves.toBeUndefined();
  });
});

describe("GraphFacade over layer-owned files inferred as test support (bd tea-rags-mcp-r8hme.55.15)", () => {
  const chainFacade = (policy?: BoundaryPolicy, readGraph = async () => devOnlyChainGraph()) => {
    const graphDb = {
      readFileDependencyGraph: vi.fn(readGraph),
      readNonPublicMemberEdges: vi.fn().mockResolvedValue([]),
      readTemporalCochangeGraph: vi.fn().mockResolvedValue(NO_COCHANGE),
      readTypeNameRows: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const readIndexedFileImports = vi.fn(readDevOnlyChainImports);
    const facade = facadeOver({
      pool: { acquireReader: vi.fn().mockResolvedValue({ graphDb, symbolTable: {} }) } as unknown as GraphDbClientPool,
      readIndexedFileImports,
      readDeclaredTestDependencies: () => ({ developmentOnly: [DEV_ONLY_PACKAGE], runtime: [] }),
      readBoundaryPolicy: policy ? declared(policy) : absent,
    });
    return { facade, graphDb, readIndexedFileImports };
  };
  const reportOf = async (policy?: BoundaryPolicy, scope: { pathPattern?: string; domain?: string } = {}) =>
    chainFacade(policy).facade.getArchitectureReport({ collection: "code_x", ...scope });

  it("reports the forbidden import a layer-owned file of the chain holds", async () => {
    const report = await reportOf(devOnlyChainPolicy());

    expect(report.violations.declaredBoundaries).toEqual([
      expect.objectContaining({
        sourceLayer: "cli",
        targetLayer: "adapters",
        evidence: {
          fileEdgeCount: 1,
          fileEdges: [
            expect.objectContaining({ sourceRelPath: "src/cli/command.ts", targetRelPath: "src/adapters/linter.ts" }),
          ],
        },
      }),
    ]);
    // Neither the script, though a layer owns it, nor the unowned helper adds an edge or a file.
    expect(report.summary.declaredBoundaries).toMatchObject({ judgedEdgeCount: 4, unassigned: { fileCount: 0 } });
  });

  it("leaves the same files out when no layer owns them, and does not count them as unassigned", async () => {
    const report = await reportOf(devOnlyChainPolicy({ withCli: false }));

    expect(report.violations.declaredBoundaries ?? []).toEqual([]);
    expect(report.summary.declaredBoundaries).toMatchObject({ judgedEdgeCount: 1, unassigned: { fileCount: 0 } });
  });

  it.each([{ pathPattern: "src/cli/**" }, { domain: "src/cli" }])("reports it under %j too", async (scope) => {
    const report = await reportOf(devOnlyChainPolicy(), scope);

    expect(report.summary.declaredBoundaries).toMatchObject({ violationCount: 1 });
  });

  it("leaves every other detector and the exclusion counts as they are without a declaration", async () => {
    const { declaredBoundaries: _judged, ...summary } = (await reportOf(devOnlyChainPolicy())).summary;
    const undeclared = (await reportOf()).summary;

    expect(undeclared.testSupport).toMatchObject({ excludedFileCount: 4 });
    expect({ ...summary, impactTiers: undefined }).toEqual({ ...undeclared, impactTiers: undefined });
  });

  it("reads the graph and the imports once, declared or not", async () => {
    for (const policy of [undefined, devOnlyChainPolicy()]) {
      const { facade, graphDb, readIndexedFileImports } = chainFacade(policy);
      await facade.getArchitectureReport({ collection: "code_x" });

      expect(graphDb.readFileDependencyGraph).toHaveBeenCalledOnce();
      expect(readIndexedFileImports).toHaveBeenCalledOnce();
    }
  });

  it("names the languages of such files as layer-owned and judged", async () => {
    const goCli = async (): Promise<FileDependencyGraph> => {
      const { files, edges } = devOnlyChainGraph();
      return {
        files: files.map((file) => (file.relPath.startsWith("src/cli/") ? { ...file, language: "go" } : file)),
        edges,
      };
    };
    const { facade } = chainFacade(devOnlyChainPolicy(), goCli);
    const undeclared = chainFacade(undefined, goCli).facade;

    await expect(facade.listLayerOwnedLanguages({ collection: "code_x" })).resolves.toEqual(["go", "typescript"]);
    await expect(facade.listProductionLanguages({ collection: "code_x" })).resolves.toEqual(["go", "typescript"]);
    await expect(undeclared.listProductionLanguages({ collection: "code_x" })).resolves.toEqual(["typescript"]);
  });

  it("counts the uses of a drafted permission over the files the draft's own layers own", async () => {
    const [ruleSet] = devOnlyChainPolicy().ruleSets;

    await expect(chainFacade().facade.countBoundaryPermissionUses({ collection: "code_x" }, ruleSet)).resolves.toEqual([
      { layer: "cli", permission: "api", edgeCount: 1 },
    ]);
  });
});
