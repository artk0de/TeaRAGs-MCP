/**
 * Declared boundaries detector (bd tea-rags-mcp-r8hme.55.5): the file edges a
 * project's own `boundaries.yml` forbids, and what the declaration says that
 * the code no longer needs.
 */
import { describe, expect, it } from "vitest";

import type {
  BoundaryException,
  BoundaryLayer,
  BoundaryPermission,
  BoundaryPolicy,
  BoundaryRuleSet,
} from "../../../../../../../src/core/contracts/types/boundary-policy.js";
import type {
  FileDependencyEdge,
  FileDependencyGraph,
} from "../../../../../../../src/core/contracts/types/codegraph.js";
import {
  detectDeclaredBoundaryViolations,
  UNASSIGNED_DIRECTORY_LIMIT,
} from "../../../../../../../src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/index.js";

const PROJECT_YML = ".tea-rags/boundaries.yml";

/** A layer owning the directory of its own name. */
function layer(name: string, ...mayDependOn: (string | BoundaryPermission)[]): BoundaryLayer {
  return {
    name,
    paths: [`${name}/**`],
    mayDependOn: mayDependOn.map((permission) => (typeof permission === "string" ? { layer: permission } : permission)),
  };
}

function policyOf(layers: BoundaryLayer[], exceptions: BoundaryException[] = []): BoundaryPolicy {
  return { ruleSets: [{ source: PROJECT_YML, layers, exceptions }] };
}

function imports(
  sourceRelPath: string,
  targetRelPath: string,
  overrides: Partial<FileDependencyEdge> = {},
): FileDependencyEdge {
  return { sourceRelPath, targetRelPath, callWeight: 1, importText: `./${targetRelPath}`, ...overrides };
}

/** Every endpoint is a walked file; `languages` names those not in "typescript". */
function graphOf(edges: FileDependencyEdge[], languages: Record<string, string> = {}): FileDependencyGraph {
  const relPaths = new Set(edges.flatMap((edge) => [edge.sourceRelPath, edge.targetRelPath]));
  return {
    files: [...relPaths].map((relPath) => ({
      relPath,
      language: languages[relPath] ?? "typescript",
      symbolCount: 1,
    })),
    edges,
  };
}

describe("detectDeclaredBoundaryViolations", () => {
  describe("violations", () => {
    it("groups the forbidden edges of one layer pair, heaviest edge first, then by path", () => {
      const light = imports("ui/b.ts", "db/x.ts", { callWeight: 1 });
      const lightEarlierPath = imports("ui/a.ts", "db/y.ts", { callWeight: 1 });
      const heavy = imports("ui/c.ts", "db/x.ts", { callWeight: 4 });

      const { violations, summary } = detectDeclaredBoundaryViolations(
        graphOf([light, heavy, lightEarlierPath]),
        policyOf([layer("ui"), layer("db")]),
      );

      expect(violations).toEqual([
        {
          breach: "forbidden",
          ruleSource: PROJECT_YML,
          sourceLayer: "ui",
          targetLayer: "db",
          fileEdges: [heavy, lightEarlierPath, light],
        },
      ]);
      expect(summary).toMatchObject({ layerCount: 2, judgedEdgeCount: 3, violationCount: 1 });
    });

    it("separates the breach kinds and orders violations by total call weight, then by names", () => {
      const isolated: BoundaryLayer = {
        name: "domains",
        paths: ["domains/*/**"],
        isolated: true,
        mayDependOn: [{ layer: "contracts", typeOnly: true }],
      };
      const { violations } = detectDeclaredBoundaryViolations(
        graphOf([
          imports("domains/a/x.ts", "domains/b/y.ts", { callWeight: 2 }),
          imports("domains/a/x.ts", "contracts/t.ts", { callWeight: 2 }),
          imports("contracts/t.ts", "domains/a/x.ts", { callWeight: 1 }),
          imports("contracts/u.ts", "domains/a/x.ts", { callWeight: 2 }),
        ]),
        policyOf([isolated, layer("contracts")]),
      );

      expect(violations.map(({ breach, sourceLayer, targetLayer }) => [breach, sourceLayer, targetLayer])).toEqual([
        ["forbidden", "contracts", "domains"],
        ["typeOnlyBreach", "domains", "contracts"],
        ["isolation", "domains", "domains"],
      ]);
    });

    it("answers the same whatever order the graph lists its edges in", () => {
      const edges = [
        imports("ui/a.ts", "db/x.ts", { callWeight: 0.1 }),
        imports("ui/b.ts", "db/x.ts", { callWeight: 0.2 }),
        imports("ui/c.ts", "db/x.ts", { callWeight: 0.3 }),
        imports("db/x.ts", "ui/a.ts", { callWeight: 0.6 }),
        imports("db/x.ts", "ui/b.ts", { typeOnly: true, callWeight: 0 }),
        imports("ui/a.ts", "loose/y.ts"),
      ];
      const policy = policyOf([layer("ui"), layer("db")], [{ from: "db/**", to: "ui/**", reason: "being untangled" }]);

      expect(detectDeclaredBoundaryViolations(graphOf([...edges].reverse()), policy)).toEqual(
        detectDeclaredBoundaryViolations(graphOf(edges), policy),
      );
    });

    it("lets a type-only edge through a type-only permission and keeps the flag on a violating one", () => {
      const typeOnlyEdge = imports("ui/a.ts", "contracts/t.ts", { typeOnly: true, callWeight: 0 });
      const forbiddenTypeOnlyEdge = imports("ui/a.ts", "db/x.ts", { typeOnly: true, callWeight: 0 });

      const { violations, summary } = detectDeclaredBoundaryViolations(
        graphOf([typeOnlyEdge, forbiddenTypeOnlyEdge]),
        policyOf([layer("ui", { layer: "contracts", typeOnly: true }), layer("contracts"), layer("db")]),
      );

      expect(violations.map(({ fileEdges }) => fileEdges)).toEqual([[forbiddenTypeOnlyEdge]]);
      expect(summary.unusedPermissions).toEqual([]);
    });
  });

  describe("edges without import evidence", () => {
    it("counts an edge without import text under its source language and never judges it", () => {
      const { violations, summary } = detectDeclaredBoundaryViolations(
        graphOf(
          [
            imports("ui/a.x", "db/b.y", { importText: undefined }),
            imports("ui/a.x", "db/c.y", { importText: null }),
            imports("ui/t.ts", "ui/u.ts"),
          ],
          { "ui/a.x": "lang-x", "db/b.y": "lang-y", "db/c.y": "lang-y" },
        ),
        policyOf([layer("ui"), layer("db")]),
      );

      expect(violations).toEqual([]);
      expect(summary.judgedEdgeCount).toBe(1);
      expect(summary.notJudged).toEqual({ withoutImportText: { "lang-x": 2 }, modelOrigin: 0 });
      // lang-y files are owned and import nothing: none of their own edges was judged.
      expect(summary.languages).toEqual({ judged: ["typescript"], notJudged: ["lang-x", "lang-y"] });
    });

    it("counts a model edge apart and never judges it", () => {
      const { violations, summary } = detectDeclaredBoundaryViolations(
        graphOf([
          imports("ui/a.ts", "db/b.ts", { origin: "model", importText: undefined }),
          imports("ui/a.ts", "db/c.ts", { origin: "model" }),
          imports("ui/a.ts", "ui/b.ts"),
        ]),
        policyOf([layer("ui"), layer("db")]),
      );

      expect(violations).toEqual([]);
      expect(summary.judgedEdgeCount).toBe(1);
      expect(summary.notJudged).toEqual({ withoutImportText: {}, modelOrigin: 2 });
      expect(summary.languages).toEqual({ judged: ["typescript"], notJudged: [] });
    });

    it("lists a language once any of its edges is judged, and not when only layerless files stop it", () => {
      const { summary } = detectDeclaredBoundaryViolations(
        graphOf(
          [
            imports("ui/a.x", "ui/b.x", { importText: undefined }),
            imports("ui/a.x", "ui/c.x"),
            imports("loose/a.z", "ui/c.x"),
          ],
          { "ui/a.x": "lang-x", "loose/a.z": "lang-z" },
        ),
        policyOf([layer("ui")]),
      );

      // "typescript" here is the owned targets, which import nothing; the layerless lang-z is absent.
      expect(summary.languages).toEqual({ judged: ["lang-x"], notJudged: ["typescript"] });
    });

    it("counts an edge whose source was never walked without naming a language for it", () => {
      const { summary } = detectDeclaredBoundaryViolations(
        { files: [], edges: [imports("ui/a.x", "db/b.x", { importText: undefined })] },
        policyOf([layer("ui"), layer("db")]),
      );

      expect(summary.notJudged.withoutImportText).toEqual({ unknown: 1 });
      expect(summary.languages).toEqual({ judged: [], notJudged: [] });
    });

    it("lists a language whose files a layer owns though no edge leaves them", () => {
      const graph = graphOf([]);
      graph.files.push({ relPath: "ui/run.x", language: "lang-x", symbolCount: 1 });

      const { summary } = detectDeclaredBoundaryViolations(graph, policyOf([layer("ui")]));

      expect(summary.languages).toEqual({ judged: [], notJudged: ["lang-x"] });
    });

    it("leaves out a language none of whose files a layer owns, with edges or without", () => {
      const graph = graphOf([imports("loose/a.z", "loose/b.z", { importText: undefined })], {
        "loose/a.z": "lang-z",
        "loose/b.z": "lang-z",
      });
      graph.files.push({ relPath: "loose/run.x", language: "lang-x", symbolCount: 1 });

      const { summary } = detectDeclaredBoundaryViolations(graph, policyOf([layer("ui")]));

      expect(summary.languages).toEqual({ judged: [], notJudged: [] });
    });

    it("names the edgeless language of a mixed project beside the judged one", () => {
      const graph = graphOf([imports("ui/a.ts", "db/b.ts")]);
      graph.files.push({ relPath: "db/seed.x", language: "lang-x", symbolCount: 1 });

      const { summary } = detectDeclaredBoundaryViolations(graph, policyOf([layer("ui", "db"), layer("db")]));

      expect(summary.languages).toEqual({ judged: ["typescript"], notJudged: ["lang-x"] });
    });

    it("does not let such an edge use an exception or a permission", () => {
      const exception = { from: "db/**", to: "ui/**", reason: "being untangled" };
      const { summary } = detectDeclaredBoundaryViolations(
        graphOf([
          imports("ui/a.ts", "db/b.ts", { importText: undefined }),
          imports("db/b.ts", "ui/a.ts", { origin: "model" }),
        ]),
        policyOf([layer("ui", "db"), layer("db")], [exception]),
      );

      expect(summary.staleExceptions).toEqual([{ ...exception, ruleSource: PROJECT_YML }]);
      expect(summary.unusedPermissions).toEqual([{ ruleSource: PROJECT_YML, layer: "ui", permission: "db" }]);
      expect(summary.exceptedEdges).toEqual([]);
    });
  });

  describe("exceptions", () => {
    it("lists an excepted edge with its reason instead of a violation", () => {
      const { violations, summary } = detectDeclaredBoundaryViolations(
        graphOf([imports("ui/b.ts", "db/x.ts"), imports("ui/a.ts", "db/x.ts", { typeOnly: true })]),
        policyOf([layer("ui"), layer("db")], [{ from: "ui/**", to: "db/**", reason: "legacy screen" }]),
      );

      expect(violations).toEqual([]);
      expect(summary.exceptedEdges).toEqual([
        { edge: { source: "ui/a.ts", target: "db/x.ts", typeOnly: true }, reason: "legacy screen" },
        { edge: { source: "ui/b.ts", target: "db/x.ts", typeOnly: false }, reason: "legacy screen" },
      ]);
      expect(summary.staleExceptions).toEqual([]);
      expect(summary.judgedEdgeCount).toBe(2);
    });

    it("reports an exception stale when no edge matches it, or when its edge is allowed anyway", () => {
      const unmatched = { from: "ui/gone.ts", to: "db/**", reason: "the file is gone" };
      const needless = { from: "ui/a.ts", to: "db/**", reason: "the permission came later" };
      const { summary } = detectDeclaredBoundaryViolations(
        graphOf([imports("ui/a.ts", "db/x.ts")]),
        policyOf([layer("ui", "db"), layer("db")], [unmatched, needless]),
      );

      expect(summary.staleExceptions).toEqual([
        { ...unmatched, ruleSource: PROJECT_YML },
        { ...needless, ruleSource: PROJECT_YML },
      ]);
      expect(summary.exceptedEdges).toEqual([]);
    });
  });

  describe("permissions", () => {
    it("reports a permission no judged edge uses; a type-only one is not used by a runtime edge", () => {
      const { summary } = detectDeclaredBoundaryViolations(
        graphOf([
          imports("ui/a.ts", "ui/b.ts"),
          imports("ui/a.ts", "contracts/t.ts"),
          imports("db/x.ts", "contracts/t.ts", { typeOnly: true }),
        ]),
        policyOf([
          layer("ui", "db", { layer: "contracts", typeOnly: true }),
          layer("db", "contracts"),
          layer("contracts"),
        ]),
      );

      expect(summary.unusedPermissions).toEqual([
        { ruleSource: PROJECT_YML, layer: "ui", permission: "db" },
        { ruleSource: PROJECT_YML, layer: "ui", permission: "contracts" },
      ]);
    });

    it("reports each cycle of permissions once", () => {
      const { summary } = detectDeclaredBoundaryViolations(
        graphOf([]),
        policyOf([
          layer("z", { layer: "y", typeOnly: true }),
          layer("y", "z"),
          layer("b", "a"),
          layer("a", "b", "z"),
          layer("free", "a"),
        ]),
      );

      expect(summary.permissionCycles).toEqual([
        { ruleSource: PROJECT_YML, layers: ["a", "b"] },
        { ruleSource: PROJECT_YML, layers: ["y", "z"] },
      ]);
    });
  });

  describe("unassigned files", () => {
    it("counts each file no layer owns once and judges none of its edges", () => {
      const graph = graphOf([
        imports("loose/a.ts", "ui/x.ts"),
        imports("loose/a.ts", "loose/b.ts"),
        imports("ui/x.ts", "root.ts"),
      ]);
      graph.files.push({ relPath: "island/alone.ts", language: "typescript", symbolCount: 1 });

      const { violations, summary } = detectDeclaredBoundaryViolations(graph, policyOf([layer("ui")]));

      expect(violations).toEqual([]);
      expect(summary.judgedEdgeCount).toBe(0);
      expect(summary.unassigned).toEqual({
        fileCount: 4,
        directoryCount: 3,
        topDirectories: [
          { directory: "loose", fileCount: 2 },
          { directory: "", fileCount: 1 },
          { directory: "island", fileCount: 1 },
        ],
      });
    });

    it("caps the directories it lists but not the count", () => {
      const graph: FileDependencyGraph = {
        files: Array.from({ length: UNASSIGNED_DIRECTORY_LIMIT + 3 }, (_, i) => ({
          relPath: `dir${i}/a.ts`,
          language: "typescript",
          symbolCount: 1,
        })),
        edges: [],
      };

      const { unassigned } = detectDeclaredBoundaryViolations(graph, policyOf([layer("ui")])).summary;

      expect(unassigned.fileCount).toBe(UNASSIGNED_DIRECTORY_LIMIT + 3);
      expect(unassigned.topDirectories).toHaveLength(UNASSIGNED_DIRECTORY_LIMIT);
      expect(unassigned.directoryCount).toBe(UNASSIGNED_DIRECTORY_LIMIT + 3);
    });
  });

  it("narrows violations to the sources admitsSource takes, and to sourcePathPattern as well", () => {
    const graph = graphOf([
      imports("ui/a.ts", "db/x.ts"),
      imports("ui/b.ts", "db/x.ts"),
      imports("db/x.ts", "ui/a.ts"),
    ]);
    const policy = policyOf([layer("ui"), layer("db")]);
    const inUi = (relPath: string) => relPath.startsWith("ui/");

    const bySource = detectDeclaredBoundaryViolations(graph, policy, { admitsSource: inUi });
    const byBoth = detectDeclaredBoundaryViolations(graph, policy, {
      admitsSource: inUi,
      sourcePathPattern: "**/a.ts",
    });

    expect(bySource.violations.map(({ sourceLayer }) => sourceLayer)).toEqual(["ui"]);
    expect(bySource.summary.scope).toEqual({ outOfScopeForbiddenEdgeCount: 1 });
    expect(byBoth.violations[0]?.fileEdges.map(({ sourceRelPath }) => sourceRelPath)).toEqual(["ui/a.ts"]);
    expect(byBoth.summary.scope).toEqual({ sourcePathPattern: "**/a.ts", outOfScopeForbiddenEdgeCount: 2 });
  });

  it("narrows violations by sourcePathPattern, and nothing the declaration itself is judged by", () => {
    const graph = graphOf([
      imports("ui/a.ts", "db/x.ts"),
      imports("db/x.ts", "ui/a.ts"),
      imports("db/x.ts", "contracts/t.ts"),
      imports("contracts/t.ts", "ui/a.ts"),
    ]);
    const policy = policyOf(
      [layer("ui", "contracts"), layer("db", "contracts"), layer("contracts")],
      [
        { from: "contracts/**", to: "ui/**", reason: "in use" },
        { from: "contracts/**", to: "db/**", reason: "stale" },
      ],
    );

    const whole = detectDeclaredBoundaryViolations(graph, policy);
    const scoped = detectDeclaredBoundaryViolations(graph, policy, { sourcePathPattern: "ui/**" });

    expect(whole.violations.map(({ sourceLayer }) => sourceLayer)).toEqual(["db", "ui"]);
    expect(scoped.violations.map(({ sourceLayer }) => sourceLayer)).toEqual(["ui"]);
    expect(scoped.summary).toEqual({
      ...whole.summary,
      violationCount: 1,
      scope: { sourcePathPattern: "ui/**", outOfScopeForbiddenEdgeCount: 1 },
    });
    expect(scoped.summary.staleExceptions.map(({ reason }) => reason)).toEqual(["stale"]);
    expect(scoped.summary.unusedPermissions).toEqual([
      { ruleSource: PROJECT_YML, layer: "ui", permission: "contracts" },
    ]);
  });

  describe("scope of a sourcePathPattern run", () => {
    const graph = graphOf([
      imports("ui/a.ts", "db/x.ts"),
      imports("db/x.ts", "ui/a.ts"),
      imports("db/y.ts", "ui/a.ts"),
      // Allowed, excepted and unjudged edges outside the pattern are not missing violations.
      imports("db/x.ts", "db/y.ts"),
      imports("contracts/t.ts", "ui/a.ts"),
      imports("db/x.ts", "ui/b.ts", { importText: undefined }),
    ]);
    const policy = policyOf(
      [layer("ui"), layer("db"), layer("contracts")],
      [{ from: "contracts/**", to: "ui/**", reason: "accepted" }],
    );

    it("says how many forbidden edges the pattern left out, so a scoped run does not read as clean", () => {
      const { violations, summary } = detectDeclaredBoundaryViolations(graph, policy, {
        sourcePathPattern: "contracts/**",
      });

      expect(violations).toEqual([]);
      expect(summary.scope).toEqual({ sourcePathPattern: "contracts/**", outOfScopeForbiddenEdgeCount: 3 });
    });

    it("reports the scope with nothing left out, and no scope without a pattern", () => {
      const all = detectDeclaredBoundaryViolations(graph, policy, { sourcePathPattern: "**" });

      expect(all.summary.scope).toEqual({ sourcePathPattern: "**", outOfScopeForbiddenEdgeCount: 0 });
      expect(detectDeclaredBoundaryViolations(graph, policy).summary).not.toHaveProperty("scope");
    });
  });

  describe("several rule sets", () => {
    const projectException = { from: "domains/a/ui/**", to: "domains/a/db/**", reason: "project accepts it" };
    const domainException = { from: "domains/a/db/**", to: "domains/a/ui/**", reason: "domain accepts it" };
    const project: BoundaryRuleSet = {
      source: PROJECT_YML,
      layers: [layer("domains", "contracts"), layer("contracts")],
      exceptions: [projectException],
    };
    const domain: BoundaryRuleSet = {
      source: ".tea-rags/boundaries/a.yml",
      root: "domains/a",
      layers: [
        { name: "ui", paths: ["domains/a/ui/**"], mayDependOn: [{ layer: "model" }] },
        { name: "db", paths: ["domains/a/db/**"], mayDependOn: [{ layer: "model" }] },
        // Reaches outside the root: an edge that leaves the root is not this set's to judge.
        { name: "model", paths: ["domains/a/model/**", "contracts/**"], mayDependOn: [] },
      ],
      exceptions: [domainException],
    };

    it("attributes violations, exceptions and permissions to the set that declares them", () => {
      const { violations, summary } = detectDeclaredBoundaryViolations(
        graphOf([
          imports("domains/a/ui/x.ts", "domains/a/db/y.ts"),
          imports("domains/a/db/y.ts", "domains/a/ui/x.ts"),
          imports("domains/a/ui/x.ts", "domains/a/model/m.ts"),
          imports("domains/a/db/y.ts", "contracts/t.ts"),
        ]),
        { ruleSets: [project, domain] },
      );

      expect(violations).toMatchObject([{ ruleSource: domain.source, sourceLayer: "ui", targetLayer: "db" }]);
      expect(summary.layerCount).toBe(5);
      expect(summary.judgedEdgeCount).toBe(4);
      expect(summary.exceptedEdges.map(({ reason }) => reason)).toEqual(["domain accepts it"]);
      expect(summary.staleExceptions).toEqual([{ ...projectException, ruleSource: project.source }]);
      expect(summary.unusedPermissions).toEqual([{ ruleSource: domain.source, layer: "db", permission: "model" }]);
    });

    describe("that declare the same layer names", () => {
      const exception = { from: "**/db/**", to: "**/ui/**", reason: "accepted" };

      function domainRuleSet(root: string, mayDependOnEachOther: boolean): BoundaryRuleSet {
        const permissions = (name: string): BoundaryPermission[] => (mayDependOnEachOther ? [{ layer: name }] : []);
        return {
          source: `.tea-rags/boundaries/${root}.yml`,
          root,
          layers: [
            { name: "ui", paths: [`${root}/ui/**`], mayDependOn: permissions("db") },
            { name: "db", paths: [`${root}/db/**`], mayDependOn: permissions("ui") },
          ],
          exceptions: [exception],
        };
      }
      const sourceOf = (root: string): string => domainRuleSet(root, true).source;

      it.each([
        { usedIn: "a", otherIn: "b" },
        { usedIn: "b", otherIn: "a" },
      ])("names the set whose permission is unused when only $usedIn uses it", ({ usedIn, otherIn }) => {
        const { summary } = detectDeclaredBoundaryViolations(
          graphOf([imports(`${usedIn}/ui/x.ts`, `${usedIn}/db/y.ts`)]),
          { ruleSets: [domainRuleSet("a", true), domainRuleSet("b", true)] },
        );

        expect(summary.unusedPermissions.filter(({ layer }) => layer === "ui")).toEqual([
          { ruleSource: sourceOf(otherIn), layer: "ui", permission: "db" },
        ]);
        expect(summary.permissionCycles).toEqual([
          { ruleSource: sourceOf("a"), layers: ["db", "ui"] },
          { ruleSource: sourceOf("b"), layers: ["db", "ui"] },
        ]);
      });

      it.each([
        { usedIn: "a", otherIn: "b" },
        { usedIn: "b", otherIn: "a" },
      ])("names the set whose equal exception is stale when only $usedIn needs it", ({ usedIn, otherIn }) => {
        const { summary } = detectDeclaredBoundaryViolations(
          graphOf([imports(`${usedIn}/db/y.ts`, `${usedIn}/ui/x.ts`)]),
          { ruleSets: [domainRuleSet("a", false), domainRuleSet("b", false)] },
        );

        expect(summary.staleExceptions).toEqual([{ ...exception, ruleSource: sourceOf(otherIn) }]);
      });
    });

    it("counts a file as unassigned only when no rule set owns it, a domain set within its root", () => {
      const { summary } = detectDeclaredBoundaryViolations(
        graphOf([imports("domains/a/ui/x.ts", "domains/a/other.ts"), imports("contracts/t.ts", "shared/s.ts")]),
        {
          ruleSets: [
            { source: PROJECT_YML, layers: [layer("contracts")], exceptions: [] },
            {
              ...domain,
              // `shared` matches a glob of the domain set but lies outside its root.
              layers: [{ name: "ui", paths: ["domains/a/ui/**", "shared/**"], mayDependOn: [] }],
              exceptions: [],
            },
          ],
        },
      );

      expect(summary.unassigned).toEqual({
        fileCount: 2,
        directoryCount: 2,
        topDirectories: [
          { directory: "domains/a", fileCount: 1 },
          { directory: "shared", fileCount: 1 },
        ],
      });
    });
  });
});
