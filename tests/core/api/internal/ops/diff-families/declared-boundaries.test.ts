/**
 * The diff-scoped `declaredBoundaries` family (bd tea-rags-mcp-r8hme.55.11):
 * the breaches of `.tea-rags/boundaries.yml` a change introduces. Both sides of
 * the change are judged by the reviewed tree's policy, so an edge that was as
 * forbidden before the change is not the change's finding.
 */
import { describe, expect, it } from "vitest";

import { catalogOf, graphOf } from "../__helpers__/diff-run-fixtures.js";
import {
  DiffDetectorRun,
  type DiffDetectorBoundaryReading,
  type DiffDetectorFindings,
} from "../../../../../../src/core/api/internal/ops/diff-detector-run.js";
import { diffDetectorFindingKey } from "../../../../../../src/core/contracts/types/architecture-finding-key.js";
import type { BoundaryEdge, BoundaryPolicy } from "../../../../../../src/core/contracts/types/boundary-policy.js";
import type { ReviewFileEdge } from "../../../../../../src/core/contracts/types/codegraph-storage.js";
import { ReviewEdgeOverlay } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/index.js";

const RULE_SOURCE = ".tea-rags/boundaries.yml";

const POLICY: BoundaryPolicy = {
  ruleSets: [
    {
      source: RULE_SOURCE,
      layers: [
        { name: "ui", paths: ["src/ui/**"], mayDependOn: [{ layer: "domain" }, { layer: "store", typeOnly: true }] },
        { name: "domain", paths: ["src/domain/**"], mayDependOn: [] },
        { name: "store", paths: ["src/store/**"], mayDependOn: [{ layer: "domain" }] },
        { name: "features", paths: ["src/features/*/**"], isolated: true, mayDependOn: [] },
      ],
      exceptions: [{ from: "src/domain/legacy.ts", to: "src/ui/**", reason: "moves out next quarter" }],
    },
  ],
};

/** One tree edge of a changed file, `typeOnly` and `withoutImportText` as the reader stamps them. */
type TreeEdge = Pick<ReviewFileEdge, "typeOnly" | "withoutImportText"> & { from: string; to: string };

const edge = (from: string, to: string, marks: Omit<TreeEdge, "from" | "to"> = {}): TreeEdge => ({
  from,
  to,
  ...marks,
});

function runWith(
  treeEdges: readonly TreeEdge[],
  reading: Partial<DiffDetectorBoundaryReading> | undefined = {},
): DiffDetectorFindings {
  const changedFiles = [...new Set(treeEdges.map(({ from }) => from))];
  const overlay = new ReviewEdgeOverlay(
    changedFiles.map((relPath) => ({
      relPath,
      edges: treeEdges
        .filter(({ from }) => from === relPath)
        .map(({ from, to, ...marks }) => ({ sourceRelPath: from, targetRelPath: to, ...marks })),
    })),
  );
  return new DiffDetectorRun({
    graph: graphOf([]),
    catalog: catalogOf(new Map()),
    ...(reading === undefined
      ? {}
      : {
          boundaries: {
            read: { state: "declared", policy: POLICY },
            staleGeneratedFiles: [],
            edgesBeforeChange: () => [],
            edgesRewrittenAs: () => [],
            isNonProduction: () => false,
            ...reading,
          },
        }),
  }).run({ changedFiles }, overlay);
}

const boundaryFindings = (result: DiffDetectorFindings) =>
  result.findings.filter(({ detector }) => detector === "declaredBoundaries");
const boundaryStatus = (result: DiffDetectorFindings) =>
  result.detectors.find(({ detector }) => detector === "declaredBoundaries");

/** The change's base side: every listed pair, keyed by its tree paths. */
const heldBefore =
  (held: readonly { tree: readonly [string, string]; before: BoundaryEdge }[]) =>
  ({ source, target }: { source: string; target: string }) =>
    held.filter(({ tree }) => tree[0] === source && tree[1] === target).map(({ before }) => before);

describe("declaredBoundaries diff family", () => {
  it("reports an added edge between two layers the policy does not connect", () => {
    const result = runWith([edge("src/domain/order.ts", "src/ui/button.ts"), edge("src/ui/a.ts", "src/domain/b.ts")]);

    expect(boundaryFindings(result)).toEqual([
      {
        detector: "declaredBoundaries",
        subject: "src/domain/order.ts -> src/ui/button.ts",
        endpoints: {
          kind: "fileEdge",
          sourceRelPath: "src/domain/order.ts",
          targetRelPath: "src/ui/button.ts",
        },
        evidence: {
          kind: "forbiddenEdge",
          breach: "forbidden",
          ruleSource: RULE_SOURCE,
          sourceLayer: "domain",
          targetLayer: "ui",
        },
        detail:
          "the diff makes src/domain/order.ts (layer domain) depend on src/ui/button.ts (layer ui), " +
          "and .tea-rags/boundaries.yml does not let domain depend on ui; " +
          "import through a layer domain may depend on; if the dependency is intended, ask the owner of " +
          ".tea-rags/boundaries.yml to add ui to domain's `mayDependOn` or this import to `exceptions` with a reason",
      },
    ]);
    expect(boundaryStatus(result)).toEqual({ detector: "declaredBoundaries", built: true, findingCount: 1 });
  });

  it("reports one finding per edge, and edges of one layer pair share the report violation's key", () => {
    const findings = boundaryFindings(
      runWith([edge("src/domain/a.ts", "src/ui/x.ts"), edge("src/domain/b.ts", "src/ui/y.ts")]),
    );

    expect(findings.map(({ subject }) => subject)).toEqual([
      "src/domain/a.ts -> src/ui/x.ts",
      "src/domain/b.ts -> src/ui/y.ts",
    ]);
    expect([...new Set(findings.map(diffDetectorFindingKey))]).toEqual([
      `declaredBoundaries@1:${JSON.stringify([RULE_SOURCE, "forbidden", "domain", "ui"])}`,
    ]);
  });

  it("names the slices' own layer when an edge crosses an isolated one", () => {
    const [finding] = boundaryFindings(runWith([edge("src/features/cart/a.ts", "src/features/pay/b.ts")]));

    expect(finding?.evidence).toMatchObject({ breach: "isolation", sourceLayer: "features", targetLayer: "features" });
    expect(finding?.detail).toContain("slices of features must not depend on each other");
  });

  it.each([
    ["src/domain/a.ts", "src/ui/b.ts"],
    ["src/ui/a.ts", "src/store/b.ts"],
    ["src/features/cart/a.ts", "src/features/pay/b.ts"],
  ])("leaves the declaration to its owner, and names no language's syntax: %s -> %s", (from, to) => {
    const detail = boundaryFindings(runWith([edge(from, to)]))[0]?.detail;

    expect(detail).toContain(`if the dependency is intended, ask the owner of ${RULE_SOURCE} to `);
    expect(detail).not.toContain("import type");
  });

  it("names the next step of each breach", () => {
    const detailOf = (from: string, to: string) => boundaryFindings(runWith([edge(from, to)]))[0]?.detail;

    expect(detailOf("src/ui/a.ts", "src/store/b.ts")).toContain(
      "make it a type-only import, in the form its language has",
    );
    expect(detailOf("src/features/cart/a.ts", "src/features/pay/b.ts")).toContain(
      "move what both slices need into a layer features may depend on",
    );
  });

  it("reports a second rule set a moved file newly breaks, though its edge already broke the first", () => {
    const [layers] = POLICY.ruleSets;
    const teams = {
      source: "team-boundaries.yml",
      layers: [
        { name: "legacy", paths: ["src/domain/order.ts"], mayDependOn: [{ layer: "screens" }] },
        { name: "sales", paths: ["src/domain/sales/**"], mayDependOn: [] },
        { name: "screens", paths: ["src/ui/**"], mayDependOn: [] },
      ],
      exceptions: [],
    };
    const [source, target] = ["src/domain/sales/order.ts", "src/ui/button.ts"];
    const before = { source: "src/domain/order.ts", target, typeOnly: false };

    const result = runWith([edge(source, target)], {
      read: { state: "declared", policy: { ruleSets: [layers, teams] } },
      edgesBeforeChange: heldBefore([{ tree: [source, target], before }]),
    });

    expect(boundaryFindings(result).map(({ evidence }) => evidence)).toEqual([
      {
        kind: "forbiddenEdge",
        breach: "forbidden",
        ruleSource: "team-boundaries.yml",
        sourceLayer: "sales",
        targetLayer: "screens",
      },
    ]);
  });

  it("stays silent on a forbidden edge the change did not add", () => {
    const pair = ["src/domain/order.ts", "src/ui/button.ts"] as const;
    const result = runWith([edge(...pair)], {
      edgesBeforeChange: heldBefore([{ tree: pair, before: { source: pair[0], target: pair[1], typeOnly: false } }]),
    });

    expect(boundaryFindings(result)).toEqual([]);
    expect(boundaryStatus(result)).toEqual({ detector: "declaredBoundaries", built: true, findingCount: 0 });
  });

  // The policy is the tree's on both sides: a rule this very diff tightened
  // forbids the old edge too, so an edge the diff did not touch is not its finding.
  it("does not blame the change for an old edge that only the edited boundaries.yml forbids", () => {
    const pair = ["src/ui/a.ts", "src/domain/b.ts"] as const;
    const tightened: BoundaryPolicy = {
      ruleSets: POLICY.ruleSets.map((ruleSet) => ({
        ...ruleSet,
        layers: ruleSet.layers.map((layer) => ({ ...layer, mayDependOn: [] })),
      })),
    };
    const read = { state: "declared", policy: tightened } as const;
    const before = { source: pair[0], target: pair[1], typeOnly: false };

    expect(
      boundaryFindings(runWith([edge(...pair)], { read, edgesBeforeChange: heldBefore([{ tree: pair, before }]) })),
    ).toEqual([]);
    expect(boundaryFindings(runWith([edge(...pair)], { read }))).toHaveLength(1);
  });

  describe("import kinds", () => {
    const pair = ["src/ui/a.ts", "src/store/db.ts"] as const;
    const before = (typeOnly: boolean) =>
      heldBefore([{ tree: pair, before: { source: pair[0], target: pair[1], typeOnly } }]);

    it("reports an import type that became a runtime import where only types are allowed", () => {
      const [finding, ...rest] = boundaryFindings(runWith([edge(...pair)], { edgesBeforeChange: before(true) }));

      expect(rest).toEqual([]);
      expect(finding?.evidence).toMatchObject({ kind: "forbiddenEdge", breach: "typeOnlyBreach" });
      expect(finding?.detail).toContain("only through type-only imports");
    });

    it("says nothing of a runtime import that became type-only", () => {
      expect(
        boundaryFindings(runWith([edge(...pair, { typeOnly: true })], { edgesBeforeChange: before(false) })),
      ).toEqual([]);
    });

    it("allows an added type-only import and reports an added runtime one", () => {
      expect(boundaryFindings(runWith([edge(...pair, { typeOnly: true })]))).toEqual([]);
      expect(boundaryFindings(runWith([edge(...pair)]))).toHaveLength(1);
    });

    it("says nothing when a runtime import was already a breach", () => {
      expect(boundaryFindings(runWith([edge(...pair)], { edgesBeforeChange: before(false) }))).toEqual([]);
    });
  });

  describe("renamed files", () => {
    it("does not report a forbidden edge that moved with its file inside the layer", () => {
      const result = runWith([edge("src/domain/new/order.ts", "src/ui/button.ts")], {
        edgesBeforeChange: heldBefore([
          {
            tree: ["src/domain/new/order.ts", "src/ui/button.ts"],
            before: { source: "src/domain/order.ts", target: "src/ui/button.ts", typeOnly: false },
          },
        ]),
      });

      expect(boundaryFindings(result)).toEqual([]);
    });

    it.each([
      ["allowed", "src/ui/order.ts"],
      ["forbidden there by another rule", "src/features/cart/order.ts"],
      ["owned by no layer", "scripts/order.ts"],
    ])("reports a kept edge the move made forbidden: before the move it was %s", (_verdict, oldPath) => {
      const result = runWith([edge("src/store/order.ts", "src/ui/button.ts")], {
        edgesBeforeChange: heldBefore([
          {
            tree: ["src/store/order.ts", "src/ui/button.ts"],
            before: { source: oldPath, target: "src/ui/button.ts", typeOnly: false },
          },
        ]),
      });

      expect(boundaryFindings(result).map(({ evidence }) => evidence)).toEqual([
        expect.objectContaining({ sourceLayer: "store", targetLayer: "ui" }),
      ]);
    });
  });

  it("never judges an edge no import names, an excepted one, or one with an end no layer owns", () => {
    const result = runWith([
      edge("src/domain/order.ts", "src/ui/button.ts", { withoutImportText: true }),
      edge("src/domain/legacy.ts", "src/ui/button.ts"),
      edge("src/domain/order.ts", "scripts/build.ts"),
    ]);

    expect(boundaryFindings(result)).toEqual([]);
  });

  it("leaves out the files the whole-repo report leaves out", () => {
    const result = runWith(
      [edge("src/domain/order.test.ts", "src/ui/button.ts"), edge("src/domain/order.ts", "src/ui/button.fixture.ts")],
      { isNonProduction: (relPath) => /\.(test|fixture)\.ts$/.test(relPath) },
    );

    expect(boundaryFindings(result)).toEqual([]);
  });

  it("reports a generated linter file that no longer matches the declaration", () => {
    const generated = ".tea-rags/generated/boundaries.eslint.mjs";
    const result = runWith([], { staleGeneratedFiles: [generated] });

    expect(boundaryFindings(result)).toEqual([
      {
        detector: "declaredBoundaries",
        subject: generated,
        endpoints: { kind: "file", relPath: generated },
        evidence: { kind: "staleLinterFile" },
        detail: `${generated} does not match what .tea-rags/boundaries.yml renders; run \`tea-rags boundaries sync\``,
      },
    ]);
    expect(boundaryFindings(result).map(diffDetectorFindingKey)).toEqual([
      `declaredBoundaries.staleLinterFile@1:${JSON.stringify([generated])}`,
    ]);
    expect(boundaryStatus(result)).toMatchObject({ built: true, findingCount: 1 });
  });

  it("leaves no trace when nothing is declared or no reading is wired", () => {
    const edges = [edge("src/domain/order.ts", "src/ui/button.ts")];
    const undeclared = runWith(edges, { read: { state: "absent" } });
    const unwired = new DiffDetectorRun({ graph: graphOf([]), catalog: catalogOf(new Map()) }).run(
      { changedFiles: ["src/domain/order.ts"] },
      new ReviewEdgeOverlay([
        {
          relPath: "src/domain/order.ts",
          edges: [{ sourceRelPath: "src/domain/order.ts", targetRelPath: "src/ui/button.ts" }],
        },
      ]),
    );

    expect(boundaryStatus(undeclared)).toBeUndefined();
    expect(JSON.stringify(undeclared)).toBe(JSON.stringify(unwired));
  });

  it("answers not built with the message of an invalid declaration, beside the other families' rows", () => {
    const message = ".tea-rags/boundaries.yml: layers.ui.mayDependOn names an unknown layer";
    const result = runWith([edge("src/domain/order.ts", "src/ui/button.ts")], { read: { state: "invalid", message } });

    expect(boundaryFindings(result)).toEqual([]);
    expect(boundaryStatus(result)).toEqual({
      detector: "declaredBoundaries",
      built: false,
      reason: message,
      findingCount: 0,
    });
    expect(result.detectors.find(({ detector }) => detector === "cycles")).toMatchObject({ built: true });
  });
});
