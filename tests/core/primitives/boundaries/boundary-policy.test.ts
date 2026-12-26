import { describe, expect, it } from "vitest";

import type {
  BoundaryEdgeVerdict,
  BoundaryException,
  BoundaryPolicy,
  BoundaryRuleSet,
} from "../../../../src/core/contracts/types/boundary-policy.js";
import {
  boundaryGlobPattern,
  boundarySlicePattern,
  compileBoundaryPolicy,
} from "../../../../src/core/primitives/boundaries/index.js";
import { BOUNDARY_POLICY_CASES, DOMAIN_BOUNDARY_POLICY, PROJECT_BOUNDARY_POLICY } from "./boundary-policy-cases.js";

describe("compileBoundaryPolicy — judge", () => {
  it.each(BOUNDARY_POLICY_CASES)("$name: $edge.source → $edge.target", ({ policy, edge, verdict }) => {
    expect(compileBoundaryPolicy(policy).judge(edge)).toEqual(verdict);
  });

  it("does not depend on the order of the rule sets", () => {
    const reversed = compileBoundaryPolicy({ ruleSets: [...DOMAIN_BOUNDARY_POLICY.ruleSets].reverse() });
    for (const { policy, edge, verdict } of BOUNDARY_POLICY_CASES) {
      if (policy === DOMAIN_BOUNDARY_POLICY) expect(reversed.judge(edge)).toEqual(verdict);
    }
  });

  it("names an unassigned file once when it is both ends", () => {
    const edge = { source: "scripts/x.ts", target: "scripts/x.ts" };
    expect(compileBoundaryPolicy(PROJECT_BOUNDARY_POLICY).judge(edge)).toEqual({
      kind: "unassigned",
      relPaths: ["scripts/x.ts"],
    });
  });

  it("answers unassigned when no rule set covers the edge", () => {
    const domainOnly = { ruleSets: DOMAIN_BOUNDARY_POLICY.ruleSets.filter(({ root }) => root !== undefined) };
    expect(compileBoundaryPolicy(domainOnly).judge({ source: "a.ts", target: "b.ts" })).toEqual({
      kind: "unassigned",
      relPaths: ["a.ts", "b.ts"],
    });
  });

  it("names the project set's unowned files when every rule set answers unassigned", () => {
    const project: BoundaryRuleSet = {
      source: "project.yml",
      layers: [{ name: "a", paths: ["r/a/**"], mayDependOn: [] }],
      exceptions: [],
    };
    const domain: BoundaryRuleSet = { source: "domain.yml", root: "r", layers: [], exceptions: [] };
    const edge = { source: "r/a/x.ts", target: "r/b/y.ts" };
    const expected = { kind: "unassigned", relPaths: ["r/b/y.ts"] };

    expect(compileBoundaryPolicy({ ruleSets: [project, domain] }).judge(edge)).toEqual(expected);
    expect(compileBoundaryPolicy({ ruleSets: [domain, project] }).judge(edge)).toEqual(expected);
  });

  it("names only the unowned file when a domain set covers the edge alone", () => {
    const domainOnly = { ruleSets: DOMAIN_BOUNDARY_POLICY.ruleSets.filter(({ root }) => root !== undefined) };
    const edge = {
      source: "src/core/domains/explore/rerank/a.ts",
      target: "src/core/domains/explore/other.ts",
    };
    expect(compileBoundaryPolicy(domainOnly).judge(edge)).toEqual({
      kind: "unassigned",
      relPaths: ["src/core/domains/explore/other.ts"],
    });
  });

  it("prefers a full permission over a type-only one for the same layer", () => {
    const policy: BoundaryPolicy = {
      ruleSets: [
        {
          source: "b.yml",
          layers: [
            { name: "a", paths: ["a/**"], mayDependOn: [{ layer: "b", typeOnly: true }, { layer: "b" }] },
            { name: "b", paths: ["b/**"], mayDependOn: [] },
          ],
          exceptions: [],
        },
      ],
    };
    expect(compileBoundaryPolicy(policy).judge({ source: "a/x", target: "b/y" })).toEqual({ kind: "allowed" });
  });

  it("compares slices by value across the globs of one layer", () => {
    const policy: BoundaryPolicy = {
      ruleSets: [
        {
          source: "b.yml",
          layers: [{ name: "features", paths: ["src/*/**", "tests/*/**"], isolated: true, mayDependOn: [] }],
          exceptions: [],
        },
      ],
    };
    const { judge } = compileBoundaryPolicy(policy);
    expect(judge({ source: "tests/a/x.ts", target: "src/a/x.ts" }).kind).toBe("allowed");
    expect(judge({ source: "tests/a/x.ts", target: "src/b/x.ts" }).kind).toBe("forbidden");
  });
});

describe("compileBoundaryPolicy — strictness order across rule sets", () => {
  const exception: BoundaryException = { from: "r/a/**", to: "r/b/**", reason: "accepted" };
  const ruleSet = (
    source: string,
    mayDependOn: BoundaryRuleSet["layers"][number]["mayDependOn"],
    exceptions: readonly BoundaryException[] = [],
  ): BoundaryRuleSet => ({
    source,
    layers: [
      { name: "a", paths: ["r/a/**"], mayDependOn },
      { name: "b", paths: ["r/b/**"], mayDependOn: [] },
    ],
    exceptions,
  });
  /** Strictest first; each answers its own kind for the same edge. */
  const byStrictness: [BoundaryEdgeVerdict["kind"], BoundaryRuleSet][] = [
    ["forbidden", ruleSet("forbidden.yml", [])],
    ["allowedTypeOnly", ruleSet("type-only.yml", [{ layer: "b", typeOnly: true }])],
    ["excepted", ruleSet("excepted.yml", [], [exception])],
    ["allowed", ruleSet("allowed.yml", [{ layer: "b" }])],
    ["unassigned", { source: "unassigned.yml", layers: [], exceptions: [] }],
  ];
  const pairs = byStrictness.flatMap(([stricter, first], index) =>
    byStrictness.slice(index + 1).map(([weaker, second]) => ({ stricter, weaker, ruleSets: [first, second] })),
  );

  it.each(pairs)("$stricter wins over $weaker", ({ stricter, ruleSets }) => {
    const edge = { source: "r/a/x.ts", target: "r/b/y.ts" };
    expect(compileBoundaryPolicy({ ruleSets }).judge(edge).kind).toBe(stricter);
    expect(compileBoundaryPolicy({ ruleSets: [...ruleSets].reverse() }).judge(edge).kind).toBe(stricter);
  });
});

describe("compileBoundaryPolicy — layerOf", () => {
  it("answers from the project rule set, wherever it is listed", () => {
    const { layerOf } = compileBoundaryPolicy({ ruleSets: [...DOMAIN_BOUNDARY_POLICY.ruleSets].reverse() });
    expect(layerOf("src/core/domains/explore/rerank/a.ts")).toBe("domains");
    expect(layerOf("src/core/api/public/x.ts")).toBe("api-public");
    expect(layerOf("src/core/api/internal/x.ts")).toBe("api");
    expect(layerOf("scripts/x.ts")).toBeUndefined();
  });

  it("owns nothing without a project rule set", () => {
    expect(compileBoundaryPolicy({ ruleSets: [] }).layerOf("src/mcp/a.ts")).toBeUndefined();
  });
});

describe("boundaryGlobPattern", () => {
  it.each([
    ["src/mcp/**", "src/mcp/a/b.ts", true],
    ["src/mcp/**", "src/mcp-extra/a.ts", false],
    ["src/mcp/**", "lib/src/mcp/a.ts", false],
    ["src/mcp/**", "src/mcp/.dir/.file", true],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/a/b.ts", false],
    ["{src,lib}/a/**", "lib/a/x.ts", true],
    ["{src}/a/**", "src/a/x.ts", true],
    ["src/a.b/**", "src/axb/x.ts", false],
    ["app/(auth)/page.tsx", "app/(auth)/page.tsx", true],
    ["app/(auth)/{a}.ts", "app/(auth)/a.ts", true],
    ["app/(auth)/page.tsx", "lib/app/(auth)/page.tsx", false],
    ["app/(auth)/page.tsx", "app/(auth)/page.tsx.bak", false],
    ["app/(auth)/**", "app/(auth)/page.tsx", false],
  ])("%s on %s → %s", (glob, relPath, matched) => {
    expect(new RegExp(boundaryGlobPattern(glob)).test(relPath)).toBe(matched);
  });
});

describe("boundarySlicePattern", () => {
  it("keeps one capture group for a glob with parentheses and a slice segment", () => {
    const pattern = boundarySlicePattern("app/(auth)/*/**");
    const match = new RegExp(pattern ?? "").exec("app/auth/a/b.ts");
    expect(match).toHaveLength(2);
    expect(match?.[1]).toBe("a");
  });

  it.each([
    ["src/core/domains/*/**", "src/core/domains/explore/q/b.ts", "explore"],
    ["src/core/domains/*/**", "src/core/domains/.hidden/b.ts", ".hidden"],
    ["*", "app", "app"],
    ["*/src/**", "app/src/x.ts", "app"],
    ["src/*/x/*/**", "src/a/x/b/c.ts", "a"],
    ["{src,lib}/*/**", "lib/explore/a.ts", "explore"],
    ["@(src|lib)/*/**", "lib/explore/a.ts", "explore"],
    ["src/*.d/*/**", "src/a.d/b/c.ts", "b"],
    ["**/features/*/**", "app/x/features/pay/a.ts", "pay"],
    ["./src/*/**", "src/a/b.ts", "a"],
    ["app/(group)/*/**", "app/group/a/b.ts", "a"],
  ])("%s on %s captures %s first", (glob, relPath, slice) => {
    const pattern = boundarySlicePattern(glob);
    if (pattern === undefined) throw new Error(`expected a slice in "${glob}"`);
    expect(new RegExp(pattern).exec(relPath)?.[1]).toBe(slice);
  });

  it.each([
    ["src/core/domains/*/**", "src/core/domains/README.md"],
    ["src/*/x/**", "src/a/y/b.ts"],
  ])("%s does not match %s, as the glob itself does not", (glob, relPath) => {
    expect(new RegExp(boundaryGlobPattern(glob)).test(relPath)).toBe(false);
    expect(new RegExp(boundarySlicePattern(glob) ?? "").test(relPath)).toBe(false);
  });

  it.each(["src/**", "src/*.ts", "src/a*/b.ts", "src/\\*/b.ts", "src/a.ts", "{src/*/a,lib}/**"])(
    "%s has no slice segment",
    (glob) => {
      expect(boundarySlicePattern(glob)).toBeUndefined();
    },
  );
});
