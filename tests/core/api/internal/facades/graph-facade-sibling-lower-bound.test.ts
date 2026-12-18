/**
 * One codegraph per collection (bd tea-rags-mcp-bp46g.12, fjfj7): a graph
 * answer for a project with code / tests sub-collections misses the edges that
 * cross into a sibling. get_callers, get_callees and find_cycles say so in
 * `notices[]`, naming the code / tests siblings; a project without such a
 * sibling answers without the notice.
 */
import { describe, expect, it, vi } from "vitest";

import type { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { GraphFacade } from "../../../../../src/core/api/internal/facades/graph-facade.js";
import type { CallerEdge } from "../../../../../src/core/contracts/types/codegraph.js";
import type { CollectionEntry, RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";

const PARENT = "code_parent";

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

function child(name: string, collectionType: CollectionEntry["collectionType"]): CollectionEntry {
  return entry(`${PARENT}_${name}`, { parent: PARENT, childName: name, collectionType });
}

function registryOf(entries: CollectionEntry[]): RegistryLookup {
  return {
    findByName: () => null,
    findByPath: () => null,
    list: () => entries,
    get: (name: string) => entries.find((e) => e.collectionName === name) ?? null,
  };
}

const CALLER: CallerEdge = { sourceSymbolId: "App#run", sourceRelPath: "src/app.ts", callExpression: "run()" };

function graphDb() {
  return {
    getCallers: vi.fn(async () => [CALLER]),
    getCallees: vi.fn(async () => []),
    getSupertypes: vi.fn(async () => []),
    getSymbolVisibilities: vi.fn(async () => []),
    lookupSymbolIdsByShortName: vi.fn(async () => []),
    getRunStats: vi.fn(async () => []),
    findCycles: vi.fn(async () => []),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

function facade(entries: CollectionEntry[]): GraphFacade {
  const pool = {
    acquireReader: vi.fn(async () => ({ graphDb: graphDb(), symbolTable: {} })),
    hasDatabase: vi.fn().mockReturnValue(true),
  } as unknown as GraphDbClientPool;
  return new GraphFacade({ pool, collectionRegistry: registryOf(entries) });
}

const WITH_CODE_SIBLINGS = [entry(PARENT), child("web", "code"), child("specs", "tests"), child("docs", "docs")];

describe("GraphFacade — lower-bound notice for code/tests sibling sub-collections (bp46g.12)", () => {
  it("get_callers names the code and tests siblings, not the docs one", async () => {
    const res = await facade(WITH_CODE_SIBLINGS).getCallers({ collection: PARENT, symbolId: "Core#run" });

    expect("callers" in res ? res.callers : []).toHaveLength(1);
    const notice = res.notices?.find((n) => n.includes("sub-collection"));
    expect(notice).toBeDefined();
    expect(notice).toContain("lower bound");
    expect(notice).toContain("web");
    expect(notice).toContain("specs");
    expect(notice).not.toContain("docs");
  });

  it("asked of a child, main is a code sibling", async () => {
    const res = await facade(WITH_CODE_SIBLINGS).getCallees({ collection: `${PARENT}_web`, symbolId: "Core#run" });

    const notice = res.notices?.find((n) => n.includes("sub-collection"));
    expect(notice).toContain("main");
    expect(notice).toContain("specs");
  });

  it("find_cycles carries the notice too", async () => {
    const res = await facade(WITH_CODE_SIBLINGS).findCycles({ collection: PARENT, scope: "file" });

    expect(res.notices?.some((n) => n.includes("lower bound") && n.includes("web"))).toBe(true);
  });

  it("only docs / config siblings → no notice", async () => {
    const res = await facade([entry(PARENT), child("docs", "docs"), child("cfg", "config")]).getCallers({
      collection: PARENT,
      symbolId: "Core#run",
    });

    expect(res).not.toHaveProperty("notices");
  });

  it("a project without sub-collections → no notice", async () => {
    const res = await facade([entry(PARENT)]).getCallers({ collection: PARENT, symbolId: "Core#run" });

    expect(res).not.toHaveProperty("notices");
  });
});
