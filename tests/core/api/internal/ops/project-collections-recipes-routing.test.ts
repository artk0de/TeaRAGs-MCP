/** Indexing and status agree that a recipes collection's files are its alone (hyp8y.1.2). */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ProjectCollectionsIndexOps,
  type CollectionIndexRunner,
} from "../../../../../src/core/api/internal/ops/project-collections-index-ops.js";
import { ProjectCollectionsStatusOps } from "../../../../../src/core/api/internal/ops/project-collections-status-ops.js";
import type { IndexCollectionRun } from "../../../../../src/core/contracts/types/collection-run.js";
import type { CollectionDeclaration } from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { compileCollectionRoute } from "../../../../../src/core/primitives/paths/index.js";

const MAIN = "code_main";
const declaration = (name: string, type: CollectionDeclaration["type"], include: string[]): CollectionDeclaration => ({
  name,
  description: name,
  type,
  include,
  exclude: [],
  env: {},
});
const docs = declaration("docs", "docs", ["**/*.md"]);
const rules = declaration("rules", "recipes", ["**/recipes/**/*.md"]);
const RECIPE = "docs/recipes/retry.md";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "recipes-routing-")));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A project whose runs record what they stamp, so status reads what indexing wrote. */
function project(collections: CollectionDeclaration[]) {
  const config = { collections, main: { description: "rest", type: "code" as const } };
  const entries = new Map<string, CollectionEntry>([
    [MAIN, { collectionName: MAIN, path: root, name: "p" } as unknown as CollectionEntry],
  ]);
  const runs = new Map<string, IndexCollectionRun>();
  const runner: CollectionIndexRunner = {
    indexCodebase: async (_path, options) => {
      const run = options?.collectionRun as IndexCollectionRun;
      runs.set(run.targetCollection, run);
      entries.set(run.targetCollection, {
        ...entries.get(run.targetCollection),
        collectionName: run.targetCollection,
        path: root,
        ...run.registryExtras,
      } as CollectionEntry);
      return { filesScanned: 1, filesIndexed: 1, chunksCreated: 1, durationMs: 1, status: "completed" };
    },
    whenEnrichmentComplete: async () => {},
    scanProject: async () => ({
      files: ["a.ts", "docs/guide.md", RECIPE].map((file) => join(root, file)),
      admissionDigest: "digest",
    }),
  };
  const registry = {
    findByPath: (path: string) => [...entries.values()].find((e) => e.path === path && !e.parent) ?? null,
    findByName: () => null,
    list: () => [...entries.values()],
    get: (name: string) => entries.get(name) ?? null,
    childrenOf: (parent: string) => [...entries.values()].filter((e) => e.parent === parent),
    findChild: (parent: string, name: string) =>
      [...entries.values()].find((e) => e.parent === parent && e.childName === name),
  };
  const index = new ProjectCollectionsIndexOps({
    registry,
    readCollections: () => config,
    ingestForMain: async () => runner,
    ingestForCollection: async () => runner,
  });
  const status = new ProjectCollectionsStatusOps({
    registry,
    readCollections: () => config,
    admissionDigest: async () => "digest",
  });
  const changedChildren = async (): Promise<string[]> =>
    ((await status.statusOf(root))?.children ?? []).filter((child) => child.routingChanged).map((child) => child.name);
  return { config, runs, entries, index, changedChildren };
}

describe("a project declaring a recipes collection", () => {
  it("indexes a recipe file into the recipes collection only", async () => {
    const { index, runs } = project([docs, rules]);

    await index.run(root);

    const holders = [...runs].filter(([, run]) => compileCollectionRoute(run.route)(RECIPE)).map(([name]) => name);
    expect(holders).toEqual([`${MAIN}__rules`]);
  });

  it("does not hand recipe files to main as docs markdown", async () => {
    const { index, runs } = project([docs, rules]);

    await index.run(root);

    expect(runs.get(MAIN)?.subCollectionDocFiles).toEqual(["docs/guide.md"]);
  });

  it("registers the sibling's declared scope, not the narrowed route", async () => {
    const { index, entries } = project([docs, rules]);

    await index.run(root);

    expect(entries.get(`${MAIN}__docs`)?.scope).toEqual({ include: ["**/*.md"], exclude: [] });
  });

  it("adding it marks the sibling's routing changed until the next run", async () => {
    const { config, index, changedChildren } = project([docs]);
    await index.run(root);
    expect(await changedChildren()).toEqual([]);

    config.collections = [docs, rules];
    expect(await changedChildren()).toEqual(["docs"]);

    await index.run(root);
    expect(await changedChildren()).toEqual([]);
  });
});
