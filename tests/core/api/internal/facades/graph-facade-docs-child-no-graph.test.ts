/**
 * A graph read addressed to a sub-collection with no codegraph of its own (a
 * docs child, run with codegraph off) answered `callers: []` with only the
 * sibling lower-bound notice (bd tea-rags-mcp-8q6st B4). Its markdown's doc
 * references live in the parent's graph (bd tea-rags-mcp-u7z8h), so the empty
 * answer now says so and names main. A child with its own graph, and a project
 * without children, answer as before.
 */
import { describe, expect, it, vi } from "vitest";

import type { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { GraphFacade } from "../../../../../src/core/api/internal/facades/graph-facade.js";
import type { CollectionEntry, RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";
import type { CollectionRouteMatcher } from "../../../../../src/core/primitives/paths/index.js";

const PARENT = "code_parent";
const HANDBOOK = "code_parent_handbook";
const WEB = "code_parent_web";

function entry(collectionName: string, extra: Partial<CollectionEntry> = {}): CollectionEntry {
  return {
    collectionName,
    path: "/repo",
    name: null,
    embeddingModel: "m",
    embeddingDimensions: 1,
    qdrantUrl: "u",
    ...extra,
  } as CollectionEntry;
}

function registryOf(entries: CollectionEntry[]): RegistryLookup {
  return {
    findByName: () => null,
    findByPath: () => null,
    list: () => entries,
    get: (name: string) => entries.find((e) => e.collectionName === name) ?? null,
  };
}

const FAMILY = registryOf([
  entry(PARENT, { name: "proj" }),
  entry(HANDBOOK, {
    parent: PARENT,
    childName: "handbook",
    scope: { include: ["handbook/**"], exclude: [] },
    collectionType: "docs",
  }),
  entry(WEB, { parent: PARENT, childName: "web", scope: { include: ["web/**"], exclude: [] }, collectionType: "code" }),
]);

const route = (collectionName: string): CollectionRouteMatcher | undefined =>
  collectionName === HANDBOOK
    ? (p) => p.startsWith("handbook/")
    : collectionName === WEB
      ? (p) => p.startsWith("web/")
      : undefined;

function graphDb() {
  return {
    getCallers: vi.fn(async () => []),
    getCallees: vi.fn(async () => []),
    getSupertypes: vi.fn(async () => []),
    getSymbolVisibilities: vi.fn(async () => []),
    lookupSymbolIdsByShortName: vi.fn(async () => []),
    getRunStats: vi.fn(async () => []),
    getFileImporters: vi.fn(async () => ({ edges: [], fileKnown: false })),
    getFileImports: vi.fn(async () => ({ edges: [], fileKnown: false })),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

/** Graph databases exist for `withGraph` only; a read of any other collection finds none. */
function poolOf(withGraph: readonly string[]): GraphDbClientPool {
  return {
    acquireReader: vi.fn(async (name: string) => {
      if (!withGraph.includes(name)) throw new Error(`no graph database for ${name}`);
      return { graphDb: graphDb(), symbolTable: {} };
    }),
    hasDatabase: vi.fn((name: string) => withGraph.includes(name)),
  } as unknown as GraphDbClientPool;
}

function facade(registry: RegistryLookup = FAMILY, withGraph: readonly string[] = [PARENT, WEB]): GraphFacade {
  return new GraphFacade({ pool: poolOf(withGraph), collectionRegistry: registry, collectionRoute: route });
}

describe("GraphFacade — a sub-collection without a codegraph names main (bd tea-rags-mcp-8q6st B4)", () => {
  it("get_callers addressed to a docs child explains the missing graph and names main", async () => {
    const res = await facade().getCallers({ collection: HANDBOOK, symbolId: "Guide#run" });

    expect(res).toHaveProperty("callers", []);
    expect(res.empty).toMatchObject({ reason: "notBuilt", inCollection: "main" });
    expect(res.empty?.message).toContain("'handbook' has no code graph");
    expect(res.empty?.message).toContain('pass collection: "main"');
    expect(res.notices ?? []).not.toEqual(
      expect.arrayContaining([expect.stringContaining("lower bound: edges into sibling")]),
    );
  });

  it("a file read of a docs child explains the missing graph the same way", async () => {
    const res = await facade().getCallees({ collection: HANDBOOK, relativePath: "handbook/guide.md" });

    expect(res.empty).toMatchObject({ reason: "notBuilt", inCollection: "main" });
  });

  // bd tea-rags-mcp-ymf05: main named the docs child, which has no graph and names main back.
  it("main never sends a file read to a child that has no graph", async () => {
    const res = await facade().getCallers({ collection: PARENT, relativePath: "handbook/guide.md" });

    expect(res.empty?.reason).toBe("unknownFile");
    expect(res.empty).not.toHaveProperty("inCollection");
  });

  it("main still names a child that has a graph", async () => {
    const res = await facade().getCallers({ collection: PARENT, relativePath: "web/app.ts" });

    expect(res.empty).toMatchObject({ reason: "unknownFile", inCollection: "web" });
  });

  it("a code child with its own graph keeps its own empty answer", async () => {
    const res = await facade().getCallers({ collection: WEB, symbolId: "Missing#run" });

    expect(res.empty?.reason).not.toBe("notBuilt");
    expect(res.empty).not.toMatchObject({ inCollection: "main", reason: "notBuilt" });
  });

  it("the parent without a graph is not told to address itself", async () => {
    const res = await facade(FAMILY, [WEB]).getCallers({ collection: PARENT, symbolId: "Missing#run" });

    expect(res.empty?.reason).not.toBe("notBuilt");
  });

  it("a project without sub-collections answers as before", async () => {
    const res = await facade(registryOf([entry(PARENT)]), []).getCallers({ collection: PARENT, symbolId: "X#y" });

    expect(res).toEqual({ callers: [] });
  });
});
