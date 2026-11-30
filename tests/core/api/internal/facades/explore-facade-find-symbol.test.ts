import { beforeEach, describe, expect, it, vi } from "vitest";

import { withScrolledPointReads } from "../../../__helpers__/scrolled-point-reads.js";
import { ExploreFacade } from "../../../../../src/core/api/internal/facades/explore-facade.js";

vi.mock("../../../../../src/core/domains/explore/rank-module.js", () => ({
  RankModule: class {
    constructor(_reranker: any, _descriptors: any) {}
    rankChunks = vi.fn().mockResolvedValue([]);
  },
}));

describe("ExploreFacade.findSymbol", () => {
  let facade: ExploreFacade;
  const mockScrollFiltered = vi.fn();
  const mockCollectionExists = vi.fn().mockResolvedValue(true);

  beforeEach(() => {
    vi.clearAllMocks();
    mockScrollFiltered.mockResolvedValue([
      {
        id: "uuid-1",
        payload: {
          symbolId: "Reranker#score",
          chunkType: "function",
          relativePath: "src/reranker.ts",
          content: "score() { return 42; }",
          startLine: 30,
          endLine: 50,
          language: "typescript",
          git: { file: { commitCount: 5 } },
        },
      },
    ]);

    facade = new ExploreFacade({
      qdrant: withScrolledPointReads({
        scrollFiltered: mockScrollFiltered,
        collectionExists: mockCollectionExists,
      }) as any,
      embeddings: { embed: vi.fn().mockResolvedValue({ embedding: [] }) } as any,
      reranker: {
        rerank: vi.fn((r: any[]) => r),
        hasCollectionStats: false,
        setCollectionStats: vi.fn(),
        getDescriptors: vi.fn().mockReturnValue([]),
        getPreset: vi.fn(),
        getPresetNames: vi.fn().mockReturnValue([]),
        getFullPreset: vi.fn().mockReturnValue(undefined),
      } as any,
      registry: {
        buildMergedFilter: vi.fn().mockReturnValue(undefined),
        getAllFilters: vi.fn().mockReturnValue([]),
        getAllPayloadSignalDescriptors: vi.fn().mockReturnValue([]),
        getEssentialPayloadKeys: vi.fn().mockReturnValue([]),
      } as any,
    });
  });

  it("returns resolved symbols from scroll results", async () => {
    // Query form MUST match the stored symbolId form per the convention
    // — `#` for instance methods, `.` for static (see
    // `.claude/rules/symbolid-convention.md`). The mock chunk above has
    // symbolId="Reranker#score" so the query uses `#` to match.
    const result = await facade.findSymbol({
      symbol: "Reranker#score",
      collection: "test_collection",
    });

    expect(result.results).toHaveLength(1);
    expect(result.results[0].payload?.symbolId).toBe("Reranker#score");
    expect(result.results[0].score).toBe(1.0);
  });

  it("builds symbolId text match filter", async () => {
    await facade.findSymbol({
      symbol: "Reranker",
      collection: "test_collection",
    });

    expect(mockScrollFiltered.mock.calls.map((call) => call.slice(0, 3))).toContainEqual([
      "test_collection",
      expect.objectContaining({
        must: expect.arrayContaining([{ key: "symbolId", match: { text: "Reranker" } }]),
      }),
      expect.any(Number),
    ]);
  });

  it("includes language filter when provided", async () => {
    await facade.findSymbol({
      symbol: "validate",
      collection: "test_collection",
      language: "typescript",
    });

    expect(mockScrollFiltered.mock.calls.map((call) => call.slice(0, 3))).toContainEqual([
      "test_collection",
      expect.objectContaining({
        must: expect.arrayContaining([
          { key: "symbolId", match: { text: "validate" } },
          { key: "language", match: { value: "typescript" } },
        ]),
      }),
      expect.any(Number),
    ]);
  });

  it("applies negation pathPattern as must_not filter", async () => {
    const deps = {
      qdrant: withScrolledPointReads({
        scrollFiltered: mockScrollFiltered,
        collectionExists: mockCollectionExists,
      }) as any,
      embeddings: { embed: vi.fn().mockResolvedValue({ embedding: [] }) } as any,
      reranker: {
        rerank: vi.fn((r: any[]) => r),
        hasCollectionStats: false,
        setCollectionStats: vi.fn(),
        getDescriptors: vi.fn().mockReturnValue([]),
        getPreset: vi.fn(),
        getPresetNames: vi.fn().mockReturnValue([]),
        getFullPreset: vi.fn().mockReturnValue(undefined),
      } as any,
      registry: {
        buildMergedFilter: vi.fn().mockReturnValue({
          must_not: [{ key: "relativePath", match: { text: "ingest/" } }],
        }),
        getAllFilters: vi.fn().mockReturnValue([]),
        getAllPayloadSignalDescriptors: vi.fn().mockReturnValue([]),
        getEssentialPayloadKeys: vi.fn().mockReturnValue([]),
      } as any,
    };
    const facadeWithFilter = new ExploreFacade(deps);

    await facadeWithFilter.findSymbol({
      symbol: "Pipeline",
      collection: "test_collection",
      pathPattern: "!**/ingest/**",
    });

    expect(mockScrollFiltered.mock.calls.map((call) => call.slice(0, 3))).toContainEqual([
      "test_collection",
      expect.objectContaining({
        must_not: [{ key: "relativePath", match: { text: "ingest/" } }],
      }),
      expect.any(Number),
    ]);
  });

  it("applies pathPattern filter to both symbol and member scrolls", async () => {
    const pathMust = [{ key: "relativePath", match: { text: "tests/" } }];
    const deps = {
      qdrant: withScrolledPointReads({
        scrollFiltered: mockScrollFiltered,
        collectionExists: mockCollectionExists,
      }) as any,
      embeddings: { embed: vi.fn().mockResolvedValue({ embedding: [] }) } as any,
      reranker: {
        rerank: vi.fn((r: any[]) => r),
        hasCollectionStats: false,
        setCollectionStats: vi.fn(),
        getDescriptors: vi.fn().mockReturnValue([]),
        getPreset: vi.fn(),
        getPresetNames: vi.fn().mockReturnValue([]),
        getFullPreset: vi.fn().mockReturnValue(undefined),
      } as any,
      registry: {
        buildMergedFilter: vi.fn().mockReturnValue({ must: pathMust }),
        getAllFilters: vi.fn().mockReturnValue([]),
        getAllPayloadSignalDescriptors: vi.fn().mockReturnValue([]),
        getEssentialPayloadKeys: vi.fn().mockReturnValue([]),
      } as any,
    };
    const facadeWithFilter = new ExploreFacade(deps);

    await facadeWithFilter.findSymbol({
      symbol: "Reranker",
      collection: "test_collection",
      pathPattern: "**/tests/**",
    });

    // Both scroll calls should include pathPattern conditions
    expect(mockScrollFiltered).toHaveBeenCalledTimes(2);

    // First call: symbolId filter + pathPattern
    const symbolFilter = mockScrollFiltered.mock.calls[0][1];
    expect(symbolFilter.must).toEqual(
      expect.arrayContaining([{ key: "symbolId", match: { text: "Reranker" } }, ...pathMust]),
    );

    // Second call: parentSymbolId filter + pathPattern
    const parentFilter = mockScrollFiltered.mock.calls[1][1];
    expect(parentFilter.must).toEqual(
      expect.arrayContaining([{ key: "parentSymbolId", match: { text: "Reranker" } }, ...pathMust]),
    );
  });

  it("returns empty results when no symbols match", async () => {
    mockScrollFiltered.mockResolvedValue([]);

    const result = await facade.findSymbol({
      symbol: "nonexistent",
      collection: "test_collection",
    });

    expect(result.results).toEqual([]);
  });

  it("throws CollectionNotFoundError when collection does not exist", async () => {
    const facadeWithMissing = new ExploreFacade({
      qdrant: {
        scrollFiltered: mockScrollFiltered,
        collectionExists: vi.fn().mockResolvedValue(false),
      } as any,
      embeddings: { embed: vi.fn().mockResolvedValue({ embedding: [] }) } as any,
      reranker: {
        rerank: vi.fn((r: any[]) => r),
        hasCollectionStats: false,
        setCollectionStats: vi.fn(),
        getDescriptors: vi.fn().mockReturnValue([]),
        getPreset: vi.fn(),
        getPresetNames: vi.fn().mockReturnValue([]),
        getFullPreset: vi.fn().mockReturnValue(undefined),
      } as any,
      registry: {
        buildMergedFilter: vi.fn().mockReturnValue(undefined),
        getAllFilters: vi.fn().mockReturnValue([]),
        getAllPayloadSignalDescriptors: vi.fn().mockReturnValue([]),
        getEssentialPayloadKeys: vi.fn().mockReturnValue([]),
      } as any,
    });

    await expect(facadeWithMissing.findSymbol({ symbol: "Anything", collection: "missing_col" })).rejects.toThrow(
      /not found/,
    );
  });

  it("rejects when both symbol and relativePath provided", async () => {
    await expect(
      facade.findSymbol({
        symbol: "Reranker",
        relativePath: "src/reranker.ts",
        collection: "test_collection",
      }),
    ).rejects.toThrow(/mutually exclusive/);
  });

  it("rejects when neither symbol nor relativePath provided", async () => {
    await expect(
      facade.findSymbol({
        collection: "test_collection",
      }),
    ).rejects.toThrow(/either symbol or relativePath is required/);
  });

  it("returns file outline for code file via relativePath", async () => {
    mockScrollFiltered.mockResolvedValue([
      {
        id: "uuid-1",
        payload: {
          symbolId: "helperFn",
          chunkType: "function",
          relativePath: "src/utils.ts",
          content: "function helperFn() {}",
          startLine: 1,
          endLine: 5,
          language: "typescript",
          name: "helperFn",
        },
      },
      {
        id: "uuid-2",
        payload: {
          symbolId: "anotherFn",
          chunkType: "function",
          relativePath: "src/utils.ts",
          content: "function anotherFn() {}",
          startLine: 10,
          endLine: 15,
          language: "typescript",
          name: "anotherFn",
        },
      },
    ]);

    // chunkCount is outside the content-mode default projection (N4, bd
    // tea-rags-mcp-r4rl1) — asked for through `fields`.
    const result = await facade.findSymbol({
      relativePath: "src/utils.ts",
      collection: "test_collection",
      fields: ["relativePath", "chunkCount"],
    });

    expect(result.results).toHaveLength(1);
    expect(result.results[0].payload?.relativePath).toBe("src/utils.ts");
    expect(result.results[0].payload?.chunkCount).toBe(2);
    // Verify it scrolled by relativePath, not symbolId — and by an EXACT
    // match, not the tokenized text predicate alone that let a path superset
    // through (bd tea-rags-mcp-znxg8). The exact form is the text+value pair
    // that rides the text index `relativePath` actually has
    // (bd tea-rags-mcp-ivp12); the `value` condition is what decides.
    expect(mockScrollFiltered).toHaveBeenCalledWith(
      "test_collection",
      {
        must: [
          { key: "relativePath", match: { text: "src/utils.ts" } },
          { key: "relativePath", match: { value: "src/utils.ts" } },
        ],
      },
      10_000,
    );
  });

  it("returns TOC for markdown file via relativePath", async () => {
    mockScrollFiltered.mockResolvedValue([
      {
        id: "doc-1",
        payload: {
          symbolId: "README.md",
          chunkType: "block",
          relativePath: "docs/guide.md",
          content: "# Introduction\nSome text",
          startLine: 1,
          endLine: 5,
          language: "markdown",
          isDocumentation: true,
          headingPath: [{ depth: 1, text: "Introduction" }],
        },
      },
      {
        id: "doc-2",
        payload: {
          symbolId: "README.md#Setup",
          chunkType: "block",
          relativePath: "docs/guide.md",
          content: "## Setup\nMore text",
          startLine: 6,
          endLine: 10,
          language: "markdown",
          isDocumentation: true,
          headingPath: [
            { depth: 1, text: "Introduction" },
            { depth: 2, text: "Setup" },
          ],
        },
      },
    ]);

    const result = await facade.findSymbol({
      relativePath: "docs/guide.md",
      collection: "test_collection",
    });

    expect(result.results).toHaveLength(1);
    // DocChunkGrouper produces a TOC-style result
    expect(result.results[0].payload?.relativePath).toBe("docs/guide.md");
  });
});
