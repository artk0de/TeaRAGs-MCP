/**
 * `get_index_metrics` reads one sub-collection's stats (bd tea-rags-mcp-0unfu):
 * `collection` next to the addressed project names a declared sub-collection,
 * `main` (or nothing) the project's own index.
 */

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ExploreFacade } from "../../../src/core/api/internal/facades/explore-facade.js";
import type { CollectionEntry, RegistryLookup } from "../../../src/core/contracts/types/registry.js";

const PARENT = "code_0unfu001";
const CHILD = `${PARENT}__docs`;

function entry(fields: Partial<CollectionEntry> & Pick<CollectionEntry, "collectionName" | "path">): CollectionEntry {
  return {
    name: null,
    embeddingModel: "m",
    embeddingDimensions: 8,
    qdrantUrl: "http://localhost:6333",
    indexedAt: "2026-12-17T00:00:00.000Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 1,
    ...fields,
  };
}

function fakeRegistry(entries: CollectionEntry[]): RegistryLookup {
  return {
    findByName: (name) => entries.find((e) => e.name === name) ?? null,
    findByPath: (path) => entries.find((e) => e.path === path && e.parent === undefined) ?? null,
    list: () => entries,
    get: (collectionName) => entries.find((e) => e.collectionName === collectionName) ?? null,
  };
}

function makeFacade(root: string) {
  const collectionRegistry = fakeRegistry([
    entry({ collectionName: PARENT, path: root, name: "proj" }),
    entry({ collectionName: CHILD, path: root, parent: PARENT, childName: "docs" }),
  ]);
  const statsCache = {
    load: vi.fn((name: string) => ({
      perSignal: new Map(),
      perLanguage: new Map(),
      distributions: {
        totalFiles: name === CHILD ? 7 : 50,
        language: {},
        chunkType: {},
        documentation: { docs: 0, code: 0 },
        topAuthors: [],
        othersCount: 0,
      },
      computedAt: Date.now(),
    })),
    lastWrittenAt: vi.fn().mockReturnValue(1),
  } as any;
  const facade = new ExploreFacade({
    qdrant: {
      collectionExists: vi.fn().mockResolvedValue(true),
      countPoints: vi.fn().mockResolvedValue(10),
      getPoint: vi.fn().mockResolvedValue(null),
    } as any,
    embeddings: { embed: vi.fn(), getDimensions: vi.fn().mockReturnValue(3) } as any,
    reranker: {
      hasCollectionStatsFor: vi.fn().mockReturnValue(false),
      setCollectionStats: vi.fn(),
      getDescriptors: vi.fn().mockReturnValue([]),
      getPreset: vi.fn().mockReturnValue(null),
      rerank: vi.fn((results: any[]) => results),
    } as any,
    registry: {
      buildFilter: vi.fn(),
      buildMergedFilter: vi.fn(),
      getAllFilters: vi.fn().mockReturnValue([]),
      getAllPayloadSignalDescriptors: vi.fn().mockReturnValue([]),
      getEssentialPayloadKeys: vi.fn().mockReturnValue([]),
    } as any,
    collectionRegistry,
    statsCache,
    payloadSignals: [],
  });
  return { facade, statsCache };
}

describe("getIndexMetrics — sub-collection selector (0unfu)", () => {
  let root: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "tea-rags-0unfu-")));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("no selector reads the project's own (main) stats", async () => {
    const { facade, statsCache } = makeFacade(root);
    const metrics = await facade.getIndexMetrics(root);
    expect(metrics.collection).toBe(PARENT);
    expect(statsCache.load).toHaveBeenCalledWith(PARENT);
    expect(statsCache.load).not.toHaveBeenCalledWith(CHILD);
  });

  it("`main` reads the project's own stats", async () => {
    const { facade, statsCache } = makeFacade(root);
    const metrics = await facade.getIndexMetrics(root, undefined, { collection: "main" });
    expect(metrics.collection).toBe(PARENT);
    expect(statsCache.load).not.toHaveBeenCalledWith(CHILD);
  });

  it("a declared sub-collection name reads that sub-collection's stats file", async () => {
    const { facade, statsCache } = makeFacade(root);
    const metrics = await facade.getIndexMetrics(root, undefined, { collection: "docs" });
    expect(metrics.collection).toBe(CHILD);
    expect(metrics.distributions.totalFiles).toBe(7);
    expect(statsCache.load).toHaveBeenCalledWith(CHILD);
    expect(statsCache.load).not.toHaveBeenCalledWith(PARENT);
  });

  it("an undeclared name throws UnknownSubCollectionError listing main + declared names", async () => {
    const { facade } = makeFacade(root);
    await expect(facade.getIndexMetrics(root, undefined, { collection: "nope" })).rejects.toMatchObject({
      code: "INPUT_UNKNOWN_SUB_COLLECTION",
      message: expect.stringContaining("Declared: main, docs"),
    });
  });

  it("`*` is refused — metrics describe one collection", async () => {
    const { facade } = makeFacade(root);
    await expect(facade.getIndexMetrics(root, undefined, { collection: "*" })).rejects.toMatchObject({
      code: "INPUT_COLLECTION_LIST_NOT_SUPPORTED",
    });
  });
});
