/**
 * Disabled sub-collections in the project run and its status (bd
 * tea-rags-mcp-qcd28): declared, so their files never fall to main, but not
 * indexed, and reported as disabled rather than orphaned.
 */
import { describe, expect, it } from "vitest";

import {
  ProjectCollectionsIndexOps,
  type ProjectCollectionsIndexOpsDeps,
} from "../../../../../src/core/api/internal/ops/project-collections-index-ops.js";
import { ProjectCollectionsStatusOps } from "../../../../../src/core/api/internal/ops/project-collections-status-ops.js";
import type { IndexOptions, IndexStats } from "../../../../../src/core/api/public/dto/ingest.js";
import type {
  CollectionDeclaration,
  CollectionsConfig,
} from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";

const ROOT = "/tmp/tea-rags-fake-project-qcd28";
const MAIN = "code_fake0002";
const declaration = (name: string, enabled?: false): CollectionDeclaration => ({
  name,
  description: name,
  type: "docs",
  include: [`${name}/**`],
  exclude: [],
  env: {},
  ...(enabled === false ? { enabled } : {}),
});
const config: CollectionsConfig = {
  collections: [declaration("docs"), declaration("off", false)],
  main: { description: "rest", type: "code" },
};
const entries = [
  { collectionName: MAIN, path: ROOT },
  { collectionName: `${MAIN}__off`, path: ROOT, parent: MAIN, childName: "off", indexedAt: "2026-12-01T00:00:00Z" },
] as CollectionEntry[];
const registry = {
  findByPath: () => entries[0],
  findByName: () => null,
  list: () => entries,
  get: (name: string) => entries.find((e) => e.collectionName === name) ?? null,
  childrenOf: () => entries.slice(1),
  findChild: (_parent: string, child: string) => entries.find((e) => e.childName === child),
};

function indexOps() {
  const calls: IndexOptions[] = [];
  const runner = {
    indexCodebase: async (_path: string, options?: IndexOptions) => {
      calls.push(options ?? {});
      return {
        filesScanned: 1,
        filesRouted: 1,
        filesIndexed: 1,
        chunksCreated: 1,
        durationMs: 1,
        status: "completed",
      } as IndexStats;
    },
    whenEnrichmentComplete: async () => {},
    scanProject: async () => ({
      files: [`${ROOT}/a.ts`, `${ROOT}/docs/b.md`, `${ROOT}/off/c.md`],
      admissionDigest: "d",
    }),
  };
  const deps: ProjectCollectionsIndexOpsDeps = {
    registry,
    readCollections: () => config,
    ingestForMain: async () => runner,
    ingestForCollection: async () => runner,
  };
  return { ops: new ProjectCollectionsIndexOps(deps), calls };
}

describe("disabled sub-collection — index run", () => {
  it("is reported skipped and never indexed, and is no orphan", async () => {
    const { ops, calls } = indexOps();
    const result = await ops.run(ROOT);
    expect(calls.map((c) => c.collectionRun?.targetCollection)).toEqual([MAIN, `${MAIN}__docs`]);
    expect(result.collections?.at(-1)).toMatchObject({
      collection: "off",
      collectionName: `${MAIN}__off`,
      status: "skipped",
      skipReason: "disabled in the collections config (enabled: false)",
    });
    expect(result.orphanCollections).toEqual([]);
  });

  it("keeps its files out of main: the remainder still subtracts its scope, doc references skip it", async () => {
    const { ops, calls } = indexOps();
    await ops.run(ROOT);
    const main = calls[0].collectionRun;
    expect(main?.route).toMatchObject({
      kind: "remainder",
      childScopes: [{ include: ["docs/**"] }, { include: ["off/**"] }],
    });
    expect(main?.subCollectionDocFiles).toEqual(["docs/b.md"]);
  });

  it.each([
    ["alone", "off"],
    ["in a list", ["docs", "off"]],
  ])("named %s it is refused before the scan", async (_, collection) => {
    const { ops, calls } = indexOps();
    await expect(ops.run(ROOT, { collection })).rejects.toMatchObject({ code: "INPUT_SUB_COLLECTION_DISABLED" });
    expect(calls).toEqual([]);
  });
});

describe("disabled sub-collection — status", () => {
  it("is a disabled child without routing or drift claims", async () => {
    const ops = new ProjectCollectionsStatusOps({
      registry,
      readCollections: () => config,
      admissionDigest: async () => "d",
      identityDriftForCollection: () => [
        { key: "EMBEDDING_MODEL", declared: "a", indexed: "b", source: "collections.yml" },
      ],
    });
    const status = await ops.statusOf(ROOT, "off");
    expect(status).toMatchObject({
      children: [{ name: "off", disabled: true, routingChanged: false }],
      orphans: [],
      routingChanged: false,
    });
    expect(status?.children[0].envDrift).toBeUndefined();
  });
});
