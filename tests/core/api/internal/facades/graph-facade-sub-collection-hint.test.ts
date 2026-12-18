/**
 * A symbol or file routed to a sub-collection, asked of its sibling (bd
 * tea-rags-mcp-bp46g.3): the empty answer keeps its reason and names the
 * sub-collection that holds the target (`empty.inCollection` + "pass
 * collection: ..."), judged by the same sub-collection route the working-tree
 * overlay uses. A project without children, or a target no sibling admits,
 * answers exactly as before.
 */
import { describe, expect, it, vi } from "vitest";

import type { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { GraphFacade } from "../../../../../src/core/api/internal/facades/graph-facade.js";
import type { SymbolVisibilityRow } from "../../../../../src/core/contracts/types/codegraph.js";
import type { CollectionEntry, RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";
import type { CollectionRouteMatcher } from "../../../../../src/core/primitives/paths/index.js";

const PARENT = "code_parent";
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
  entry(WEB, { parent: PARENT, childName: "web", scope: { include: ["web/**"], exclude: [] }, collectionType: "code" }),
]);

/** The route the bootstrap wires (createWorkingTreeCollectionRoute), reduced to this fixture's one scope. */
const route = (collectionName: string): CollectionRouteMatcher | undefined =>
  collectionName === WEB
    ? (p) => p.startsWith("web/")
    : collectionName === PARENT
      ? (p) => !p.startsWith("web/")
      : undefined;

function graphDb(symbols: SymbolVisibilityRow[] = []) {
  return {
    getCallers: vi.fn(async () => []),
    getCallees: vi.fn(async () => []),
    getSupertypes: vi.fn(async () => []),
    getSymbolVisibilities: vi.fn(async (ids: readonly string[]) => symbols.filter((r) => ids.includes(r.symbolId))),
    lookupSymbolIdsByShortName: vi.fn(async () => []),
    getRunStats: vi.fn(async () => []),
    getFileImporters: vi.fn(async () => ({ edges: [], fileKnown: false })),
    getFileImports: vi.fn(async () => ({ edges: [], fileKnown: false })),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

function poolOf(dbs: Record<string, ReturnType<typeof graphDb>>): GraphDbClientPool {
  return {
    acquireReader: vi.fn(async (name: string) => ({ graphDb: dbs[name] ?? graphDb(), symbolTable: {} })),
    hasDatabase: vi.fn().mockReturnValue(true),
  } as unknown as GraphDbClientPool;
}

const WEB_SYMBOL: SymbolVisibilityRow = { relPath: "web/app.ts", symbolId: "WebApp#run", visibility: null };

function facade(registry: RegistryLookup = FAMILY, withRoute = true): GraphFacade {
  return new GraphFacade({
    pool: poolOf({ [PARENT]: graphDb(), [WEB]: graphDb([WEB_SYMBOL]) }),
    collectionRegistry: registry,
    ...(withRoute ? { collectionRoute: route } : {}),
  });
}

describe("GraphFacade — empty answer names the sub-collection holding the target (bp46g.3)", () => {
  it("an unknown file a child's route admits names that child", async () => {
    const res = await facade().getCallers({ collection: PARENT, relativePath: "web/app.ts" });

    expect(res.empty).toMatchObject({ reason: "unknownFile", inCollection: "web" });
    expect(res.empty?.message).toContain('pass collection: "web"');
  });

  it("an unknown symbol a child's graph holds under its route names that child", async () => {
    const res = await facade().getCallees({ collection: PARENT, symbolId: "WebApp#run" });

    expect(res.empty).toMatchObject({ reason: "unknownSymbol", inCollection: "web" });
    expect(res.empty?.message).toContain('pass collection: "web"');
  });

  it("asked of the child, a file of the parent's remainder names main", async () => {
    const res = await facade().getCallees({ collection: WEB, relativePath: "src/core.ts" });

    expect(res.empty).toMatchObject({ reason: "unknownFile", inCollection: "main" });
  });

  it("a file no sibling route admits keeps the plain unknownFile answer", async () => {
    const res = await facade().getCallers({ collection: PARENT, relativePath: "src/missing.ts" });

    expect(res.empty?.reason).toBe("unknownFile");
    expect(res.empty).not.toHaveProperty("inCollection");
  });

  it("a project without sub-collections answers as before", async () => {
    const res = await facade(registryOf([entry(PARENT)])).getCallers({
      collection: PARENT,
      relativePath: "web/app.ts",
    });

    expect(res.empty?.reason).toBe("unknownFile");
    expect(res.empty).not.toHaveProperty("inCollection");
  });

  it("without the route wired no hint is guessed", async () => {
    const res = await facade(FAMILY, false).getCallers({ collection: PARENT, relativePath: "web/app.ts" });

    expect(res.empty).not.toHaveProperty("inCollection");
  });
});
