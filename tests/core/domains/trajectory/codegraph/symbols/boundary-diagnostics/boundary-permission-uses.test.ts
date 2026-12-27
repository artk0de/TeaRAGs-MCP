import { describe, expect, it } from "vitest";

import type { BoundaryRuleSet } from "../../../../../../../src/core/contracts/types/boundary-policy.js";
import type { FileDependencyEdge } from "../../../../../../../src/core/contracts/types/codegraph.js";
import { countBoundaryPermissionUses } from "../../../../../../../src/core/domains/trajectory/codegraph/symbols/boundary-diagnostics/index.js";

const ruleSet: BoundaryRuleSet = {
  source: "draft",
  layers: [
    // Listed first, so it owns its files although `app` matches them too.
    { name: "app-api", paths: ["app/api/**"], mayDependOn: [] },
    { name: "app", paths: ["app/**"], mayDependOn: [{ layer: "app-api" }, { layer: "core" }] },
    { name: "core", paths: ["core/**"], mayDependOn: [{ layer: "app", typeOnly: true }] },
  ],
  exceptions: [],
};

const edge = (sourceRelPath: string, targetRelPath: string, more: Partial<FileDependencyEdge> = {}) => ({
  sourceRelPath,
  targetRelPath,
  callWeight: 1,
  importText: "x",
  ...more,
});

describe("countBoundaryPermissionUses", () => {
  it("counts the import edges each permission lets through, in declaration order", () => {
    const edges: FileDependencyEdge[] = [
      edge("app/a.ts", "core/x.ts"),
      edge("app/b.ts", "core/x.ts", { typeOnly: true }),
      edge("app/a.ts", "app/api/index.ts"),
      edge("app/a.ts", "app/b.ts"),
      edge("app/a.ts", "elsewhere/z.ts"),
      edge("core/x.ts", "app/a.ts"),
      edge("core/x.ts", "app/b.ts", { typeOnly: true }),
    ];

    expect(countBoundaryPermissionUses({ files: [], edges }, ruleSet)).toEqual([
      { layer: "app", permission: "app-api", edgeCount: 1 },
      { layer: "app", permission: "core", edgeCount: 2 },
      { layer: "core", permission: "app", edgeCount: 1 },
    ]);
  });

  it("leaves out edges that carry no import evidence, as the detector does", () => {
    const edges = [
      edge("app/a.ts", "core/x.ts", { importText: undefined }),
      edge("app/a.ts", "core/y.ts", { origin: "model" }),
    ];

    expect(countBoundaryPermissionUses({ files: [], edges }, ruleSet).map(({ edgeCount }) => edgeCount)).toEqual([
      0, 0, 0,
    ]);
  });
});
