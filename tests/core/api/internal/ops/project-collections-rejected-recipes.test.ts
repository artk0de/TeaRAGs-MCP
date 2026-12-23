/**
 * Rejected recipe files are named per collection, with their reasons, in the
 * project's index result and status (bd tea-rags-mcp-hyp8y.1.6).
 */

import { describe, expect, it } from "vitest";

import {
  ProjectCollectionsIndexOps,
  type CollectionIndexRunner,
} from "../../../../../src/core/api/internal/ops/project-collections-index-ops.js";
import { ProjectCollectionsStatusOps } from "../../../../../src/core/api/internal/ops/project-collections-status-ops.js";
import type { IndexStats } from "../../../../../src/core/api/public/dto/ingest.js";
import type {
  CollectionDeclaration,
  CollectionsConfig,
} from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import type { RejectedRecipeFile, UnmatchedRecipePath } from "../../../../../src/core/types.js";

const ROOT = "/tmp/tea-rags-fake-project-hyp8y16";
const MAIN = "code_fakehyp8";
const rejected: RejectedRecipeFile[] = [{ path: "recipes/a.md", field: "what", reason: "is missing" }];

const declaration = (name: string, type: CollectionDeclaration["type"]): CollectionDeclaration => ({
  name,
  description: `${name} collection`,
  type,
  include: [`${name}/**`],
  exclude: [],
  env: {},
});
const entry = (fields: Partial<CollectionEntry> & { collectionName: string }): CollectionEntry =>
  ({ path: ROOT, indexedAt: "2026-12-23T10:00:00.000Z", ...fields }) as CollectionEntry;

const mainEntry = entry({ collectionName: MAIN, name: "proj" });
const children = ["docs", "recipes"].map((childName) =>
  entry({ collectionName: `${MAIN}__${childName}`, name: null, parent: MAIN, childName }),
);
const config: CollectionsConfig = {
  collections: [declaration("docs", "docs"), declaration("recipes", "recipes")],
  main: { description: "everything else", type: "code" },
};
const registry = {
  findByPath: (path: string) => (path === ROOT ? mainEntry : null),
  findByName: () => null,
  list: () => [mainEntry, ...children],
  get: (name: string) => [mainEntry, ...children].find((e) => e.collectionName === name) ?? null,
  childrenOf: (parent: string) => (parent === MAIN ? children : []),
  findChild: (_parent: string, childName: string) => children.find((c) => c.childName === childName),
};
const runner = (extra: Partial<IndexStats> = {}): CollectionIndexRunner => ({
  indexCodebase: async () => ({
    filesScanned: 1,
    filesIndexed: 1,
    chunksCreated: 1,
    durationMs: 1,
    status: "completed",
    ...extra,
  }),
  whenEnrichmentComplete: async () => {},
  scanProject: async () => ({ files: [], admissionDigest: "digest-1" }),
});

describe("rejected recipe files per collection", () => {
  it("the index result carries them on the recipes collection's outcome only", async () => {
    const ops = new ProjectCollectionsIndexOps({
      registry,
      readCollections: () => config,
      ingestForMain: async () => runner(),
      ingestForCollection: async ({ collectionType }: { collectionType?: string }) =>
        runner(collectionType === "recipes" ? { rejectedRecipeFiles: rejected } : {}),
    });

    const { collections } = await ops.run(ROOT);

    expect(collections?.map((c) => [c.collection, c.rejectedRecipeFiles])).toEqual([
      ["main", undefined],
      ["docs", undefined],
      ["recipes", rejected],
    ]);
    expect(collections?.[1]).not.toHaveProperty("rejectedRecipeFiles");
  });

  it("the index result carries the paths globs naming no file, read after a recipes run only", async () => {
    const unmatched: UnmatchedRecipePath[] = [{ path: "recipes/a.md", glob: "src/gone/**" }];
    const asked: string[][] = [];
    const ops = new ProjectCollectionsIndexOps({
      registry,
      readCollections: () => config,
      ingestForMain: async () => runner(),
      ingestForCollection: async () => runner(),
      unmatchedRecipePathsOf: async (root, collectionName) => {
        asked.push([root, collectionName]);
        return unmatched;
      },
    });

    const { collections } = await ops.run(ROOT);

    expect(collections?.map((c) => c.unmatchedRecipePaths)).toEqual([undefined, undefined, unmatched]);
    expect(asked).toEqual([[ROOT, `${MAIN}__recipes`]]);
  });

  it("a failed glob check leaves the finished run completed", async () => {
    const ops = new ProjectCollectionsIndexOps({
      registry,
      readCollections: () => config,
      ingestForMain: async () => runner(),
      ingestForCollection: async () => runner(),
      unmatchedRecipePathsOf: async () => Promise.reject(new Error("qdrant is gone")),
    });

    const { collections } = await ops.run(ROOT);

    expect(collections?.at(-1)).toMatchObject({ collection: "recipes", status: "completed" });
    expect(collections?.at(-1)).not.toHaveProperty("unmatchedRecipePaths");
  });

  it("the project status carries them on the recipes collection's row only", async () => {
    const ops = new ProjectCollectionsStatusOps({
      registry,
      readCollections: () => config,
      admissionDigest: async () => "digest-1",
      rejectedRecipeFilesOf: async (collectionName: string) =>
        collectionName === `${MAIN}__recipes` ? rejected : undefined,
    });

    const status = await ops.statusOf(ROOT);

    expect(status?.children.map((c) => [c.name, c.rejectedRecipeFiles])).toEqual([
      ["docs", undefined],
      ["recipes", rejected],
    ]);
    expect(status?.children[0]).not.toHaveProperty("rejectedRecipeFiles");
  });
});
