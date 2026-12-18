/**
 * A sub-collection's embedding-identity drift reaches the index result and the
 * status report (bd tea-rags-mcp-bp46g.2). Editing a child's EMBEDDING_MODEL in
 * collections.yml keeps the stamped model on an incremental run; the drift that
 * names it rides that child's outcome / status row — never main's.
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
  EmbeddingIdentityDrift,
} from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";

const ROOT = "/tmp/tea-rags-fake-project-bp46g2";
const MAIN = "code_fake0002";
const declared = { EMBEDDING_MODEL: "model-docs-next" };
const docsDrift: EmbeddingIdentityDrift = {
  key: "EMBEDDING_MODEL",
  declared: "model-docs-next",
  indexed: "model-docs",
  source: "collections.yml",
};

function declaration(name: string, env: Record<string, string> = {}): CollectionDeclaration {
  return { name, description: `${name} collection`, type: "docs", include: [`${name}/**`], exclude: [], env };
}

function entry(fields: Partial<CollectionEntry> & { collectionName: string }): CollectionEntry {
  return { path: ROOT, indexedAt: "2026-12-16T10:00:00.000Z", ...fields } as CollectionEntry;
}

const mainEntry = entry({ collectionName: MAIN, name: "proj" });
const docsEntry = entry({ collectionName: `${MAIN}__docs`, name: null, parent: MAIN, childName: "docs" });
const config: CollectionsConfig = {
  collections: [declaration("docs", declared), declaration("tests")],
  main: { description: "everything else", type: "code" },
};

const stats = (): IndexStats => ({
  filesScanned: 2,
  filesRouted: 2,
  filesIndexed: 2,
  chunksCreated: 5,
  durationMs: 1,
  status: "completed",
});

const runner: CollectionIndexRunner = {
  indexCodebase: async () => stats(),
  whenEnrichmentComplete: async () => {},
  scanProject: async () => ({ files: [], admissionDigest: "digest-1" }),
};

const registry = {
  findByPath: (path: string) => (path === ROOT ? mainEntry : null),
  findByName: () => null,
  list: () => [mainEntry, docsEntry],
  get: (name: string) => [mainEntry, docsEntry].find((e) => e.collectionName === name) ?? null,
  childrenOf: (parent: string) => (parent === MAIN ? [docsEntry] : []),
  findChild: (parent: string, childName: string) => (parent === MAIN && childName === "docs" ? docsEntry : undefined),
};

function indexOps(identityDriftForCollection: ProjectCollectionsIndexOpsDrift): ProjectCollectionsIndexOps {
  return new ProjectCollectionsIndexOps({
    registry,
    readCollections: () => config,
    ingestForMain: async () => runner,
    ingestForCollection: async () => runner,
    identityDriftForCollection,
  });
}

type ProjectCollectionsIndexOpsDrift = (
  child: { entry?: CollectionEntry; parent: CollectionEntry; declarationEnv: Record<string, string> },
  run?: { mode?: "live" | "rebuild" },
) => EmbeddingIdentityDrift[];

describe("ProjectCollectionsIndexOps — a child's identity drift (bp46g.2)", () => {
  it("carries the drift a live run of a registered child kept, on that child's outcome only", async () => {
    const seen: { childName?: string; mode?: string; declarationEnv: Record<string, string> }[] = [];
    const result = await indexOps((child, run) => {
      seen.push({ childName: child.entry?.childName, mode: run?.mode, declarationEnv: child.declarationEnv });
      return child.entry?.childName === "docs" ? [docsDrift] : [];
    }).run(ROOT);

    expect(seen).toContainEqual({ childName: "docs", mode: "live", declarationEnv: declared });
    const byName = new Map(result.collections?.map((c) => [c.collection, c]));
    expect(byName.get("docs")?.envDrift).toEqual([docsDrift]);
    expect(byName.get("tests")).not.toHaveProperty("envDrift");
    expect(byName.get("main")).not.toHaveProperty("envDrift");
  });

  it("drops drift sourced from the process env — a server's spawn env is not the child's declaration", async () => {
    const result = await indexOps(() => [{ ...docsDrift, source: "env" }]).run(ROOT);
    expect(result.collections?.find((c) => c.collection === "docs")).not.toHaveProperty("envDrift");
  });
});

describe("ProjectCollectionsStatusOps#statusOf — a child's identity drift (bp46g.2)", () => {
  function statusOps(identityDriftForCollection: ProjectCollectionsIndexOpsDrift): ProjectCollectionsStatusOps {
    return new ProjectCollectionsStatusOps({
      registry,
      readCollections: () => config,
      admissionDigest: async () => "digest-1",
      identityDriftForCollection,
    });
  }

  it("carries a declared child's live identity drift on its row", async () => {
    const seen: { mode?: string; declarationEnv: Record<string, string> }[] = [];
    const report = await statusOps((child, run) => {
      seen.push({ mode: run?.mode, declarationEnv: child.declarationEnv });
      return [docsDrift];
    }).statusOf(ROOT);

    expect(report?.children.find((c) => c.name === "docs")?.envDrift).toEqual([docsDrift]);
    expect(seen).toEqual([{ mode: "live", declarationEnv: declared }]);
  });

  it("drops env-sourced drift and adds no key when nothing drifted", async () => {
    const report = await statusOps(() => [{ ...docsDrift, source: "env" }]).statusOf(ROOT);
    expect(report?.children.find((c) => c.name === "docs")).not.toHaveProperty("envDrift");
  });
});
