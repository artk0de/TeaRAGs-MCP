/**
 * trace_path over one collection's codegraph misses every path through a code /
 * tests sibling sub-collection (bd tea-rags-mcp-bp46g.12, fjfj7). The answer
 * carries the same lower-bound line get_callers / get_callees / find_cycles
 * carry; a project without such a sibling answers without it.
 */
import { describe, expect, it, vi } from "vitest";

import { GraphFacade } from "../../../../../src/core/api/internal/facades/graph-facade.js";
import { TracePathOps } from "../../../../../src/core/api/internal/ops/trace-path-ops.js";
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

function graphDb() {
  return {
    getCalleeEdgesScoped: vi.fn(async () => new Map()),
    getSymbolRelPaths: vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, [`src/${id}.ts`]]))),
    getRustcDriverStatus: vi.fn(async () => null),
    getCallers: vi.fn(async () => []),
    getCallees: vi.fn(async () => []),
    getSupertypes: vi.fn(async () => []),
    getSymbolVisibilities: vi.fn(async () => []),
    lookupSymbolIdsByShortName: vi.fn(async () => []),
    getRunStats: vi.fn(async () => []),
    findCycles: vi.fn(async () => []),
    close: vi.fn(async () => undefined),
  };
}

function pool() {
  return { acquireReader: vi.fn(async () => ({ graphDb: graphDb(), symbolTable: {} })), hasDatabase: () => true };
}

function opsOver(entries: CollectionEntry[]): TracePathOps {
  return new TracePathOps({
    pool: pool() as never,
    qdrant: { scrollBySymbolIds: vi.fn(async () => []) },
    reranker: { rerank: vi.fn() } as never,
    collectionRegistry: registryOf(entries),
    resolveActiveCollection: async (n: string) => n as never,
  });
}

const WITH_CODE_SIBLINGS = [entry(PARENT), child("web", "code"), child("specs", "tests"), child("docs", "docs")];

const siblingNotice = (notices: string[] | undefined): string | undefined =>
  notices?.find((n) => n.includes("sub-collection"));

describe("TracePathOps — lower-bound notice for code/tests sibling sub-collections (bp46g.12)", () => {
  it("names the code and tests siblings, not the docs one", async () => {
    const res = await opsOver(WITH_CODE_SIBLINGS).tracePath({ collection: PARENT, from: "main", to: "engine" });

    const notice = siblingNotice(res.notices);
    expect(notice).toContain("lower bound");
    expect(notice).toContain("web");
    expect(notice).toContain("specs");
    expect(notice).not.toContain("docs");
  });

  it("is the same line the graph facade answers carry", async () => {
    const trace = await opsOver(WITH_CODE_SIBLINGS).tracePath({ collection: PARENT, from: "main", to: "engine" });
    const cycles = await new GraphFacade({
      pool: pool() as never,
      collectionRegistry: registryOf(WITH_CODE_SIBLINGS),
    }).findCycles({ collection: PARENT, scope: "file" });

    expect(siblingNotice(trace.notices)).toBeDefined();
    expect(siblingNotice(trace.notices)).toBe(siblingNotice(cycles.notices));
  });

  it("asked of a child, main is a code sibling", async () => {
    const res = await opsOver(WITH_CODE_SIBLINGS).tracePath({
      collection: `${PARENT}_web`,
      from: "main",
      to: "engine",
    });

    expect(siblingNotice(res.notices)).toContain("main");
  });

  it("only docs / config siblings → no notice", async () => {
    const res = await opsOver([entry(PARENT), child("docs", "docs"), child("cfg", "config")]).tracePath({
      collection: PARENT,
      from: "main",
      to: "engine",
    });

    expect(res).not.toHaveProperty("notices");
  });

  it("a project without sub-collections → no notice", async () => {
    const res = await opsOver([entry(PARENT)]).tracePath({ collection: PARENT, from: "main", to: "engine" });

    expect(res).not.toHaveProperty("notices");
  });
});
