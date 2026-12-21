/**
 * find_symbol `contains:` through the facade (bd tea-rags-mcp-d0z7b.6): input
 * validation, the optional matcher dep, the lean row projection with
 * `hitLines`, the `contains` summary, the working-tree marker, and the answer
 * parsing against find_symbol's output schema.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ExploreFacade } from "../../../../../src/core/api/internal/facades/explore-facade.js";
import {
  ContainsLiteralTooShortError,
  ContainsUnavailableError,
  InvalidParameterError,
} from "../../../../../src/core/api/public/errors.js";
import { FindSymbolOutputSchema } from "../../../../../src/core/api/tools/output-schemas.js";
import type { LiteralHit, LiteralMatcher } from "../../../../../src/core/contracts/types/literal-match.js";
import type { ScrollChunk } from "../../../../../src/core/domains/explore/chunk-grouping/types.js";
import type { WorkingTreeView } from "../../../../../src/core/domains/explore/working-tree/index.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/index.js";
import { codeRow, fakeWorkingTreeView } from "../../../domains/explore/__fixtures__/working-tree-view.js";

const INDEX: ScrollChunk[] = [
  codeRow("m1", {
    symbolId: "Foo#bar",
    relativePath: "src/lib/foo.ts",
    startLine: 10,
    endLine: 20,
    content: "bar() {\n  needle();\n}",
    git: { file: { commitCount: 3 } },
  }),
];

function qdrantHolding(rows: ScrollChunk[]) {
  const scrollFiltered = vi.fn(async (_c: string, filter: Record<string, any>) => {
    const named = new Set<string>();
    for (const branch of filter.should ?? []) {
      for (const condition of branch.must) if (condition.match.value !== undefined) named.add(condition.match.value);
    }
    return rows.filter((row) => named.has(row.payload.relativePath as string));
  });
  return {
    collectionExists: vi.fn().mockResolvedValue(true),
    scrollFiltered,
    getCollectionInfo: vi.fn().mockResolvedValue({ hybridEnabled: true, pointsCount: 0 }),
    getPoint: vi.fn().mockResolvedValue(null),
    ensurePayloadIndex: vi.fn().mockResolvedValue(undefined),
  } as any;
}

const reranker = {
  hasCollectionStatsFor: vi.fn().mockReturnValue(false),
  setCollectionStats: vi.fn(),
  getCollectionStats: vi.fn().mockReturnValue(undefined),
  getPreset: vi.fn().mockReturnValue({ similarity: 1 }),
  getFullPreset: vi.fn().mockReturnValue(undefined),
  getDescriptors: vi.fn().mockReturnValue([]),
  rerank: vi.fn((results: any[]) => results),
} as any;

const registry = {
  buildFilter: vi.fn().mockReturnValue(undefined),
  buildMergedFilter: vi.fn().mockImplementation((_typed: any, raw?: any) => raw),
  getAllFilters: vi.fn().mockReturnValue([]),
  getAllPayloadSignalDescriptors: vi.fn().mockReturnValue([]),
  getEssentialPayloadKeys: vi.fn().mockReturnValue([]),
} as any;

const HITS: LiteralHit[] = [
  { relativePath: "src/lib/foo.ts", line: 11 },
  { relativePath: "config/app.yml", line: 3 },
];

describe("ExploreFacade.findSymbol contains", () => {
  let registryDir: string;
  let collectionRegistry: CollectionRegistry;

  beforeEach(() => {
    registryDir = mkdtempSync(join(tmpdir(), "find-symbol-contains-"));
    collectionRegistry = new CollectionRegistry(registryDir);
  });

  afterEach(() => {
    rmSync(registryDir, { recursive: true, force: true });
  });

  const matcherAnswering = (hits: LiteralHit[] = HITS) => ({
    match: vi.fn<LiteralMatcher["match"]>().mockResolvedValue({ hits, truncated: false }),
  });

  const facade = (opts: { matcher?: LiteralMatcher; view?: WorkingTreeView } = {}) =>
    new ExploreFacade({
      qdrant: qdrantHolding(INDEX),
      embeddings: { embed: vi.fn() } as any,
      reranker,
      registry,
      collectionRegistry,
      payloadSignals: [],
      essentialKeys: [],
      ...(opts.matcher ? { literalMatcher: opts.matcher } : {}),
      ...(opts.view ? { workingTreeOverlay: { view: vi.fn().mockResolvedValue(opts.view) } } : {}),
    });

  describe("input", () => {
    it.each([
      ["symbol", { contains: ["needle"], symbol: "Foo" }],
      ["symbols", { contains: ["needle"], symbols: ["Foo"] }],
      ["relativePath", { contains: ["needle"], relativePath: "src/lib/foo.ts" }],
      ["no literal", { contains: [] }],
      ["six literals", { contains: ["aaa", "bbb", "ccc", "ddd", "eee", "fff"] }],
      ["limit over 20", { contains: ["needle"], limit: 21 }],
      ["rerank", { contains: ["needle"], rerank: "hotspots" }],
    ])("rejects contains with %s", async (_case, extra) => {
      const failure = facade({ matcher: matcherAnswering() }).findSymbol({ collection: "code_x", ...extra });
      await expect(failure).rejects.toBeInstanceOf(InvalidParameterError);
      await expect(failure).rejects.toThrow(/contains/);
    });

    it("rejects a literal shorter than 3 chars with a typed error naming it", async () => {
      const failure = facade({ matcher: matcherAnswering() }).findSymbol({
        collection: "code_x",
        contains: ["needle", "ab"],
      });
      await expect(failure).rejects.toBeInstanceOf(ContainsLiteralTooShortError);
      await expect(failure).rejects.toThrow(/"ab"/);
    });

    it("refuses contains when no literal matcher is wired", async () => {
      await expect(facade().findSymbol({ collection: "code_x", contains: "needle" })).rejects.toBeInstanceOf(
        ContainsUnavailableError,
      );
    });
  });

  describe("answer", () => {
    it("answers lean member rows with hitLines and the contains summary", async () => {
      const matcher = matcherAnswering();
      const view = fakeWorkingTreeView({});

      const response = await facade({ matcher, view }).findSymbol({ collection: "code_x", contains: "needle" });

      expect(matcher.match).toHaveBeenCalledWith(
        expect.objectContaining({ root: "/tree", literals: ["needle"], ignoreCase: false }),
      );
      expect(response.results).toEqual([
        {
          id: "m1",
          score: 1,
          payload: {
            hitLines: [11],
            symbolId: "Foo#bar",
            relativePath: "src/lib/foo.ts",
            startLine: 10,
            endLine: 20,
            content: "bar() {\n  needle();\n}",
          },
        },
      ]);
      expect(response.contains).toEqual({
        totalHits: 2,
        totalMembers: 1,
        truncated: false,
        uncovered: [{ relativePath: "config/app.yml", lines: [3] }],
      });
      expect(response.workingTree?.tree).toBe("/tree");
    });

    it("drops bodies under metaOnly", async () => {
      const response = await facade({ matcher: matcherAnswering(), view: fakeWorkingTreeView({}) }).findSymbol({
        collection: "code_x",
        contains: ["needle"],
        metaOnly: true,
      });

      expect(response.results[0].payload).not.toHaveProperty("content");
      expect(response.results[0].payload).toHaveProperty("hitLines", [11]);
    });

    it("parses against find_symbol's output schema", async () => {
      const response = await facade({ matcher: matcherAnswering(), view: fakeWorkingTreeView({}) }).findSymbol({
        collection: "code_x",
        contains: ["needle"],
      });
      const wire = JSON.parse(JSON.stringify({ results: response.results, contains: response.contains }));

      expect(z.object(FindSymbolOutputSchema).strict().parse(wire)).toEqual(wire);
    });
  });

  describe("collection route (bd tea-rags-mcp-vuv1h)", () => {
    it("narrows the hits to the route of the addressed collection", async () => {
      const collectionRoute = vi.fn((name: string) =>
        name === "code_x" ? (relativePath: string) => relativePath.startsWith("src/") : undefined,
      );
      const explore = new ExploreFacade({
        qdrant: qdrantHolding(INDEX),
        embeddings: { embed: vi.fn() } as any,
        reranker,
        registry,
        collectionRegistry,
        payloadSignals: [],
        essentialKeys: [],
        literalMatcher: matcherAnswering(),
        workingTreeOverlay: { view: vi.fn().mockResolvedValue(fakeWorkingTreeView({})) },
        collectionRoute,
      });

      const response = await explore.findSymbol({ collection: "code_x", contains: "needle" });

      expect(collectionRoute).toHaveBeenCalledWith("code_x", "/tree");
      expect(response.contains).toEqual({ totalHits: 1, totalMembers: 1, truncated: false, uncovered: [] });
    });
  });
});
