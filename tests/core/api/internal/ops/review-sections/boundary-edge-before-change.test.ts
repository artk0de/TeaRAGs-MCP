/**
 * What the declaredBoundaries diff family compares a tree edge with (bd
 * tea-rags-mcp-r8hme.55.11): the same edge before the change, at the paths its
 * files had then. The reads are the review's own, over real git repositories.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readReviewChangeEdges } from "../../../../../../src/core/api/internal/ops/review-sections/architecture-section.js";
import { boundaryEdgesBeforeChange } from "../../../../../../src/core/api/internal/ops/review-sections/boundary-edge-before-change.js";
import type { FileDependencyEdge } from "../../../../../../src/core/contracts/types/codegraph.js";
import {
  collectSymbols,
  DefaultSymbolIdComposer,
  LanguageFactory,
} from "../../../../../../src/core/domains/language/index.js";
import { ReviewEdgeOverlay } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/index.js";

const languageFactory = await LanguageFactory.preloaded({});
const extraction = { languageFactory, collectSymbols, composer: new DefaultSymbolIdComposer() };

const trees: string[] = [];
afterEach(() => {
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true });
});

/** A repository whose merge-base holds `base` and whose working tree holds `tree` instead. */
async function readChange(change: {
  base: Record<string, string>;
  tree: Record<string, string>;
  renamedFrom?: Record<string, string>;
}) {
  const workTree = mkdtempSync(join(tmpdir(), "boundary-edge-before-"));
  trees.push(workTree);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: workTree,
      encoding: "utf8",
    }).trim();
  const write = (files: Record<string, string>) => {
    for (const [relPath, text] of Object.entries(files)) {
      mkdirSync(dirname(join(workTree, relPath)), { recursive: true });
      writeFileSync(join(workTree, relPath), text);
    }
  };
  git("init", "-q");
  write(change.base);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  for (const relPath of Object.keys(change.base)) rmSync(join(workTree, relPath));
  write(change.tree);

  const renamedFrom = new Map(Object.entries(change.renamedFrom ?? {}));
  const files = Object.keys(change.tree).filter((relPath) => change.tree[relPath] !== change.base[relPath]);
  const edges = await readReviewChangeEdges(
    {
      workTree,
      mergeBase: git("rev-parse", "HEAD"),
      files,
      touchedFiles: new Set([...files, ...renamedFrom.values()]),
      renamedFrom,
    },
    extraction,
  );
  const changeAtBase = await edges.readEdgesAtBase?.();
  return { edges, before: onlyEdgeBefore({ ...changeAtBase, indexedEdges: [], renamedFrom }) };
}

/** The single edge the reading answers, in the cases where at most one import can. */
function onlyEdgeBefore(reading: Parameters<typeof boundaryEdgesBeforeChange>[0]) {
  const edgesBefore = boundaryEdgesBeforeChange(reading);
  return (pair: { source: string; target: string }) => {
    const [edge, ...others] = edgesBefore(pair);
    expect(others).toEqual([]);
    return edge;
  };
}

const TARGET = "export const b = 1;\nexport type B = number;\n";

describe("boundaryEdgesBeforeChange", () => {
  it("answers the merge-base's import kind of a kept edge, and nothing for an added one", async () => {
    const { before } = await readChange({
      base: {
        "src/a.ts": 'import type { B } from "./b.js";\nexport type A = B;\n',
        "src/b.ts": TARGET,
        "src/c.ts": TARGET,
      },
      tree: {
        "src/a.ts": 'import { b } from "./b.js";\nimport { b as c } from "./c.js";\nexport const a = b + c;\n',
        "src/b.ts": TARGET,
        "src/c.ts": TARGET,
      },
    });

    expect(before({ source: "src/a.ts", target: "src/b.ts" })).toEqual({
      source: "src/a.ts",
      target: "src/b.ts",
      typeOnly: true,
    });
    expect(before({ source: "src/a.ts", target: "src/c.ts" })).toBeUndefined();
  });

  it("answers a moved file's edge at the path the file had", async () => {
    const { before } = await readChange({
      base: { "src/a.ts": 'import { b } from "./b.js";\nexport const a = b;\n', "src/b.ts": TARGET },
      tree: { "src/new/a.ts": 'import { b } from "../b.js";\nexport const a = b;\n', "src/b.ts": TARGET },
      renamedFrom: { "src/new/a.ts": "src/a.ts" },
    });

    expect(before({ source: "src/new/a.ts", target: "src/b.ts" })).toEqual({
      source: "src/a.ts",
      target: "src/b.ts",
      typeOnly: false,
    });
  });

  it("answers an edge whose target moved, though the base text names a path the tree lost", async () => {
    const { before, edges } = await readChange({
      base: {
        "src/a.ts": 'import type { B } from "./b.js";\nimport { b } from "./c.js";\nexport const a: B = b;\n',
        "src/b.ts": TARGET,
        "src/c.ts": TARGET,
      },
      tree: {
        "src/a.ts": 'import type { B } from "./new/b.js";\nimport { b } from "./new/c.js";\nexport const a: B = b;\n',
        "src/new/b.ts": TARGET,
        "src/new/c.ts": TARGET,
      },
      renamedFrom: { "src/new/b.ts": "src/b.ts", "src/new/c.ts": "src/c.ts" },
    });

    expect(before({ source: "src/a.ts", target: "src/new/b.ts" })).toEqual({
      source: "src/a.ts",
      target: "src/b.ts",
      typeOnly: true,
    });
    expect(before({ source: "src/a.ts", target: "src/new/c.ts" })).toMatchObject({
      target: "src/c.ts",
      typeOnly: false,
    });
    // The other families read the base as they did: these edges are not in it.
    expect(edges.baseOverlay?.edgesFrom("src/a.ts")).toEqual([]);
    expect(edges.baseEdges?.targetsAtBase("src/a.ts")).toEqual(new Set());
  });

  describe("over the indexed graph", () => {
    const indexed = (edge: Partial<FileDependencyEdge>): FileDependencyEdge => ({
      sourceRelPath: "src/a.ts",
      targetRelPath: "src/b.ts",
      callWeight: 1,
      importText: "./b.js",
      ...edge,
    });
    const pair = { source: "src/a.ts", target: "src/b.ts" };
    const readBase = new ReviewEdgeOverlay([{ relPath: "src/a.ts", edges: [] }]);

    it("answers for a source whose base could not be read", () => {
      const indexedEdges = [indexed({ typeOnly: true })];

      expect(onlyEdgeBefore({ indexedEdges })(pair)).toEqual({ ...pair, typeOnly: true });
      expect(onlyEdgeBefore({ indexedEdges, edgesAtBase: readBase })(pair)).toBeUndefined();
    });

    it.each([
      ["a call-derived edge", { importText: undefined }],
      ["a model's edge", { origin: "model" as const }],
    ])("does not count %s as an edge", (_name, marks) => {
      expect(onlyEdgeBefore({ indexedEdges: [indexed(marks)] })(pair)).toBeUndefined();
    });
  });

  it("does not count a base edge no import named", () => {
    const edgesAtBase = new ReviewEdgeOverlay([
      {
        relPath: "src/a.ts",
        edges: [{ sourceRelPath: "src/a.ts", targetRelPath: "src/b.ts", withoutImportText: true }],
      },
    ]);

    expect(
      onlyEdgeBefore({ indexedEdges: [], edgesAtBase })({ source: "src/a.ts", target: "src/b.ts" }),
    ).toBeUndefined();
  });
});
