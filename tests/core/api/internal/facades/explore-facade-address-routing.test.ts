/**
 * find_symbol is an ADDRESS lookup (2026-12-19 live defect): with a project
 * (or path) and no `collection`, the address is read where it lives — a file
 * in the sub-collection whose route owns it, a directory listed across the
 * project's collections, a symbol / contains looked up in every collection.
 * An explicit `collection`, and a project without children, keep the
 * single-collection read exactly.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { ExploreFacade } from "../../../../../src/core/api/internal/facades/explore-facade.js";
import { ExploreOps } from "../../../../../src/core/api/internal/ops/explore-ops.js";
import type { ExploreResponse } from "../../../../../src/core/api/public/dto/explore.js";
import type { CollectionEntry, RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";

function entry(fields: Partial<CollectionEntry> & Pick<CollectionEntry, "collectionName" | "path">): CollectionEntry {
  return {
    name: null,
    embeddingModel: "m",
    embeddingDimensions: 8,
    qdrantUrl: "http://localhost:6333",
    indexedAt: "2026-12-19T00:00:00.000Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 1,
    ...fields,
  };
}

const ENTRIES = [
  entry({ name: "pix", collectionName: "code_pix", path: "/repo/pix" }),
  entry({ collectionName: "code_pix__docs", path: "/repo/pix", parent: "code_pix", childName: "docs" }),
  entry({ name: "api", collectionName: "code_api", path: "/repo/api" }),
];

const registry: RegistryLookup = {
  findByName: (name) => ENTRIES.find((e) => e.name === name) ?? null,
  findByPath: (path) => ENTRIES.find((e) => e.path === path && e.parent === undefined) ?? null,
  list: () => ENTRIES,
  get: (collectionName) => ENTRIES.find((e) => e.collectionName === collectionName) ?? null,
};

/** The docs child owns every markdown file; main is the remainder. */
const collectionRoute = (collectionName: string) =>
  collectionName === "code_pix__docs" ? (relPath: string) => relPath.endsWith(".md") : undefined;

function facade(): ExploreFacade {
  return new ExploreFacade({
    qdrant: {} as any,
    embeddings: {} as any,
    reranker: { getDescriptors: vi.fn().mockReturnValue([]), getPresetNames: vi.fn().mockReturnValue([]) } as any,
    registry: { getAllFilters: vi.fn().mockReturnValue([]), getEssentialPayloadKeys: vi.fn() } as any,
    collectionRegistry: registry,
    collectionRoute,
  });
}

type Answer = (request: Record<string, unknown>) => ExploreResponse | Promise<ExploreResponse>;

function spyFindSymbol(answer: Answer) {
  return vi
    .spyOn(ExploreOps.prototype, "findSymbol")
    .mockImplementation(async (request) => answer(request as unknown as Record<string, unknown>));
}

const UNKNOWN_PATH: ExploreResponse = {
  results: [],
  empty: { reason: "unknownPath", message: "no indexed file or directory at that path" },
};

function fileRow(relativePath: string): ExploreResponse["results"][number] {
  return { id: relativePath, score: 1, payload: { relativePath, content: `outline of ${relativePath}` } };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ExploreFacade — find_symbol address routing to sub-collections", () => {
  it("a relativePath file a child owns is read from that child with project only", async () => {
    const findSymbol = spyFindSymbol((request) =>
      request.collection === "code_pix__docs" ? { results: [fileRow("docs/guide.md")] } : UNKNOWN_PATH,
    );
    const response = await facade().findSymbol({ project: "pix", relativePath: "docs/guide.md" });

    expect(findSymbol.mock.calls.map(([r]) => r.collection)).toEqual(["code_pix__docs"]);
    expect(findSymbol.mock.calls[0]?.[0]).toMatchObject({ project: "pix", path: "/repo/pix" });
    expect(response.results.map((r) => r.payload?.relativePath)).toEqual(["docs/guide.md"]);
    expect(response.results[0]?.collection).toBe("docs");
    expect(response.empty).toBeUndefined();
  });

  it("a relativePath file main owns keeps the single-collection request, byte-identical", async () => {
    const findSymbol = spyFindSymbol(() => ({ results: [fileRow("src/a.ts")] }));
    const response = await facade().findSymbol({ project: "pix", relativePath: "src/a.ts" });

    expect(findSymbol).toHaveBeenCalledTimes(1);
    expect(findSymbol.mock.calls[0]?.[0]).toEqual({ project: "pix", relativePath: "src/a.ts" });
    expect(response).toEqual({ results: [fileRow("src/a.ts")] });
  });

  it("a child file read from a linked worktree carries the caller's tree to the child", async () => {
    const findSymbol = spyFindSymbol(() => ({ results: [fileRow("docs/guide.md")] }));
    await facade().findSymbol({ project: "pix", path: "/wt/pix", relativePath: "docs/guide.md" });

    expect(findSymbol.mock.calls[0]?.[0]).toMatchObject({
      project: "pix",
      path: "/wt/pix",
      collection: "code_pix__docs",
    });
  });

  it("a directory is listed across main and the children, merged and sorted", async () => {
    spyFindSymbol((request) => {
      if (request.collection === "code_pix__docs") {
        return {
          results: [fileRow("src/README.md")],
          directory: {
            kind: "directory",
            dir: "src",
            subdirs: [{ dir: "src/core", fileCount: 2 }],
            total: 1,
            truncated: false,
          },
        };
      }
      return {
        results: [fileRow("src/b.ts"), fileRow("src/a.ts")].sort((x, y) =>
          String(x.payload?.relativePath).localeCompare(String(y.payload?.relativePath)),
        ),
        directory: {
          kind: "directory",
          dir: "src",
          subdirs: [
            { dir: "src/core", fileCount: 5 },
            { dir: "src/cli", fileCount: 1 },
          ],
          total: 2,
          truncated: false,
        },
      };
    });
    const response = await facade().findSymbol({ project: "pix", relativePath: "src" });

    expect(response.results.map((r) => r.payload?.relativePath)).toEqual(["src/README.md", "src/a.ts", "src/b.ts"]);
    expect(response.directory).toEqual({
      kind: "directory",
      dir: "src",
      subdirs: [
        { dir: "src/cli", fileCount: 1 },
        { dir: "src/core", fileCount: 7 },
      ],
      total: 3,
      truncated: false,
    });
    expect(response.empty).toBeUndefined();
  });

  it("a directory only a child holds is listed from that child", async () => {
    spyFindSymbol((request) =>
      request.collection === "code_pix__docs"
        ? {
            results: [fileRow("website/docs/intro.md")],
            directory: { kind: "directory", dir: "website/docs", subdirs: [], total: 1, truncated: false },
          }
        : UNKNOWN_PATH,
    );
    const response = await facade().findSymbol({ project: "pix", relativePath: "website/docs" });

    expect(response.results.map((r) => r.payload?.relativePath)).toEqual(["website/docs/intro.md"]);
    expect(response.directory?.total).toBe(1);
    expect(response.empty).toBeUndefined();
  });

  it("a doc:<hash> symbol held by a child is found with project only", async () => {
    const findSymbol = spyFindSymbol((request) =>
      request.collection === "code_pix__docs"
        ? { results: [{ id: "d1", score: 1, payload: { relativePath: "docs/guide.md", symbolId: "doc:abc123" } }] }
        : { results: [], empty: { reason: "unknownSymbol", message: "no symbol" } },
    );
    const response = await facade().findSymbol({ project: "pix", symbol: "doc:abc123" });

    expect(findSymbol.mock.calls.map(([r]) => r.collection)).toEqual(["code_pix", "code_pix__docs"]);
    expect(response.results.map((r) => r.payload?.symbolId)).toEqual(["doc:abc123"]);
    expect(response.results[0]?.collection).toBe("docs");
    expect(response.empty).toBeUndefined();
  });

  it("a symbols batch is answered across the collections; a miss in one is not a miss", async () => {
    spyFindSymbol((request) =>
      request.collection === "code_pix__docs"
        ? {
            results: [{ id: "d1", score: 1, payload: { relativePath: "docs/guide.md", symbolId: "doc:abc123" } }],
            missing: [{ request: "Foo#bar", message: "not found" }],
          }
        : {
            results: [{ id: "c1", score: 1, payload: { relativePath: "src/foo.ts", symbolId: "Foo#bar" } }],
            missing: [{ request: "doc:abc123", message: "not found" }],
          },
    );
    const response = await facade().findSymbol({ project: "pix", symbols: ["Foo#bar", "doc:abc123"] });

    expect(response.results.map((r) => r.payload?.symbolId).sort()).toEqual(["Foo#bar", "doc:abc123"]);
    expect(response.missing).toBeUndefined();
  });

  it("contains merges the hits of main and the children", async () => {
    spyFindSymbol((request) =>
      request.collection === "code_pix__docs"
        ? {
            results: [{ id: "d1", score: 1, payload: { relativePath: "docs/guide.md", startLine: 1, endLine: 9 } }],
            contains: { totalHits: 1, totalMembers: 1, truncated: false, uncovered: [] },
          }
        : {
            results: [{ id: "c1", score: 1, payload: { relativePath: "src/a.ts", startLine: 1, endLine: 9 } }],
            contains: { totalHits: 2, totalMembers: 1, truncated: false, uncovered: [] },
          },
    );
    const response = await facade().findSymbol({ project: "pix", contains: "needle" });

    expect(response.results.map((r) => r.payload?.relativePath).sort()).toEqual(["docs/guide.md", "src/a.ts"]);
    expect(response.contains).toMatchObject({ totalHits: 3, totalMembers: 2, truncated: false });
  });

  it("an explicit collection keeps today's single-collection read", async () => {
    const findSymbol = spyFindSymbol(() => ({ results: [fileRow("docs/guide.md")] }));
    await facade().findSymbol({ project: "pix", collection: "main", relativePath: "docs/guide.md" });
    await facade().findSymbol({ project: "pix", collection: "main", symbol: "doc:abc123" });

    expect(findSymbol.mock.calls.map(([r]) => r)).toEqual([
      { project: "pix", collection: "main", relativePath: "docs/guide.md" },
      { project: "pix", collection: "main", symbol: "doc:abc123" },
    ]);
  });

  it.each([
    ["relativePath", { relativePath: "docs/guide.md" }],
    ["symbol", { symbol: "Foo#bar" }],
    ["contains", { contains: "needle" }],
  ])("a project without sub-collections reads its one collection unchanged (%s)", async (_case, address) => {
    const answer = { results: [fileRow("docs/guide.md")] };
    const findSymbol = spyFindSymbol(() => answer);
    const response = await facade().findSymbol({ project: "api", ...address });

    expect(findSymbol).toHaveBeenCalledTimes(1);
    expect(findSymbol.mock.calls[0]?.[0]).toEqual({ project: "api", ...address });
    expect(response).toBe(answer);
  });

  it("a failing child degrades; the other collections still answer", async () => {
    spyFindSymbol((request) => {
      if (request.collection === "code_pix__docs") {
        throw Object.assign(new Error("collection not found"), { code: "NOT_INDEXED" });
      }
      return { results: [{ id: "c1", score: 1, payload: { relativePath: "src/foo.ts", symbolId: "Foo#bar" } }] };
    });
    const response = await facade().findSymbol({ project: "pix", symbol: "Foo#bar" });

    expect(response.results.map((r) => r.payload?.symbolId)).toEqual(["Foo#bar"]);
    expect(response.degraded).toEqual([
      { project: "pix", collection: "docs", error: { code: "NOT_INDEXED", message: "collection not found" } },
    ]);
  });

  it("a file whose owning child fails falls back to the other collections and names the degradation", async () => {
    spyFindSymbol((request) => {
      if (request.collection === "code_pix__docs") {
        throw Object.assign(new Error("collection not found"), { code: "NOT_INDEXED" });
      }
      return UNKNOWN_PATH;
    });
    const response = await facade().findSymbol({ project: "pix", relativePath: "docs/guide.md" });

    expect(response.results).toEqual([]);
    expect(response.empty?.reason).toBe("unknownPath");
    expect(response.degraded).toEqual([
      { project: "pix", collection: "docs", error: { code: "NOT_INDEXED", message: "collection not found" } },
    ]);
  });
});
