/**
 * IndexingOps — similarity thresholds and area tags of a recipes collection
 * (bd tea-rags-mcp-hyp8y.1.7), written into its stats cache by the stats refresh
 * every run ends with. The refresh fires more than once per run, so what it
 * embeds is observable through a recording embedder.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { StatsCache } from "../../../../../src/core/adapters/filesystem/stats-cache.js";
import { IndexingOps, type IndexingOpsDeps } from "../../../../../src/core/api/internal/ops/indexing-ops.js";
import type { RecipePayload } from "../../../../../src/core/contracts/types/recipe.js";
import {
  computeRecipeCalibration,
  recipeNullScores,
} from "../../../../../src/core/domains/ingest/infra/recipe-calibration.js";
import { resolveCollectionName } from "../../../../../src/core/primitives/ids/collection-identity.js";
import { decodeVector } from "../../../../../src/core/primitives/math/index.js";
import type { ChangeStats } from "../../../../../src/core/types.js";

const COLLECTION = "code_recipes";

const NOTHING_CHANGED: ChangeStats = {
  filesAdded: 0,
  filesModified: 0,
  filesDeleted: 0,
  filesNewlyIgnored: 0,
  filesNewlyUnignored: 0,
  filesRetried: 0,
  chunksAdded: 0,
  chunksDeleted: 0,
  durationMs: 5,
  status: "completed",
};

interface ScrollOptions {
  with_payload: boolean;
  with_vector: boolean;
}

interface StoredRecipe {
  payload: { relativePath: string; recipe: RecipePayload };
  vector: number[];
}

function recipePoint(index: number, overrides: Partial<RecipePayload> = {}): StoredRecipe {
  return {
    payload: {
      relativePath: `recipes/${index}.md`,
      recipe: {
        when: [`situation ${index} a`, `situation ${index} b`],
        what: `rule ${index}`,
        triggers: [],
        tags: [`tag_${index}`],
        paths: [`src/area${index}/**`],
        ...overrides,
      },
    },
    vector: [Math.cos(index), Math.sin(index), 0.5],
  };
}

const recipePoints = (count: number): StoredRecipe[] => Array.from({ length: count }, (_, i) => recipePoint(i));

/** Deterministic vector per text; every call is recorded with the side it was embedded on. */
function vectorOf(text: string): number[] {
  const seed = [...text].reduce((sum, char, i) => sum + char.charCodeAt(0) * (i + 1), 0);
  return [Math.cos(seed), Math.sin(seed), 0.25];
}

class RecordingEmbedder {
  readonly queryTexts: string[] = [];
  readonly documentTexts: string[] = [];
  readonly batchSizes: number[] = [];
  readonly callOptions: unknown[] = [];
  model = "granite";
  failure: Error | undefined;

  readonly provider = {
    ...this.side(this.documentTexts),
    embed: vi.fn().mockResolvedValue([0]),
    getModel: () => this.model,
    resolveModelInfo: vi.fn(),
    forQueries: () => ({ ...this.side(this.queryTexts), getModel: () => this.model }),
  };

  private side(texts: string[]) {
    return {
      embedBatch: async (batch: string[], options?: unknown) => {
        this.batchSizes.push(batch.length);
        this.callOptions.push(options);
        texts.push(...batch);
        await Promise.resolve();
        if (this.failure) throw this.failure;
        return batch.map((text) => ({ embedding: vectorOf(text), dimensions: 3 }));
      },
    };
  }
}

describe("IndexingOps — stats of a recipes collection", () => {
  let dir: string;
  let statsCache: StatsCache;
  let embedder: RecordingEmbedder;
  let points: { payload: Record<string, unknown>; vector?: unknown }[];
  let scroll: Mock<(name: string, options: ScrollOptions) => Promise<{ points: unknown[]; next_page_offset: null }>>;
  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "recipe-stats-"));
    statsCache = new StatsCache(dir);
    embedder = new RecordingEmbedder();
    points = recipePoints(10);
    scroll = vi.fn(async (_name, options) => ({
      points: points.map((point, id) => ({
        id,
        ...(options.with_payload ? { payload: point.payload } : {}),
        ...(options.with_vector ? { vector: point.vector } : {}),
      })),
      next_page_offset: null,
    }));
    errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorLog.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  function opsFor(contentType: string | undefined = "recipes", embeddingIdentity = "identity-1"): IndexingOps {
    return new IndexingOps({
      qdrant: {
        collectionExists: vi.fn().mockResolvedValue(true),
        aliases: { listAliases: vi.fn().mockResolvedValue([]) },
        getPoint: vi.fn().mockResolvedValue(null),
        getPointOrThrow: vi.fn().mockResolvedValue(null),
        client: { scroll },
        async *scrollWithVectors(name: string) {
          yield (await scroll(name, { with_payload: true, with_vector: true })).points;
        },
      },
      embeddings: embedder.provider,
      embeddingIdentity,
      config: { chunkSize: 1000, userSetChunkSize: false, collectionContentType: contentType },
      indexing: {},
      reindex: { reindexChanges: vi.fn().mockResolvedValue(NOTHING_CHANGED) },
      enrichment: {
        setEnrichmentProgress: vi.fn(),
        whenComplete: vi.fn().mockResolvedValue(undefined),
        whenCompletionsSettled: vi.fn().mockResolvedValue(undefined),
        runRecovery: vi.fn().mockResolvedValue(undefined),
      },
      snapshotDir: dir,
      statsCache,
      allPayloadSignals: [{ key: "language", type: "string", description: "lang" }],
      statsAccumulators: [],
    } as unknown as IndexingOpsDeps);
  }

  it("stores the thresholds of every when line scored against the other recipes' stored vectors", async () => {
    await opsFor().refreshStatsByCollection(COLLECTION);

    const recipes = recipePoints(10);
    const expected = computeRecipeCalibration(
      recipeNullScores(
        recipes.flatMap(({ payload }, recipeIndex) =>
          payload.recipe.when.map((line) => ({ recipeIndex, vector: vectorOf(line) })),
        ),
        recipes.map(({ vector }) => vector),
      ),
      10,
    );
    expect(expected).toBeDefined();
    expect(statsCache.load(COLLECTION)?.recipes?.calibration).toEqual(expected);
  });

  it("stores the vectors of every recipe's own when lines beside the thresholds", async () => {
    await opsFor().refreshStatsByCollection(COLLECTION);

    const { whenVectors = {} } = statsCache.load(COLLECTION)?.recipes ?? {};
    expect(Object.keys(whenVectors)).toEqual(recipePoints(10).map(({ payload }) => payload.relativePath));
    for (const { payload } of recipePoints(10)) {
      expect(whenVectors[payload.relativePath].map(decodeVector)).toEqual(
        payload.recipe.when.map((line) => vectorOf(line).map(Math.fround)),
      );
    }
  });

  it("embeds the when lines on the query side, without waiting out a provider outage", async () => {
    await opsFor().refreshStatsByCollection(COLLECTION);

    expect(embedder.queryTexts).toEqual(recipePoints(10).flatMap(({ payload }) => payload.recipe.when));
    expect(embedder.documentTexts).toEqual([]);
    expect(embedder.callOptions).toEqual([{ maxRecoveryWaitMs: 0 }]);
  });

  it("splits a large collection's when lines into bounded embedding calls", async () => {
    points = recipePoints(80);
    await opsFor().refreshStatsByCollection(COLLECTION);

    expect(embedder.queryTexts).toHaveLength(160);
    expect(Math.max(...embedder.batchSizes)).toBeLessThanOrEqual(96);
    expect(statsCache.load(COLLECTION)?.recipes?.calibration?.recipeCount).toBe(80);
  });

  it("stores the area and tags of every recipe that has tags", async () => {
    points = [recipePoint(0), recipePoint(1, { tags: [] }), recipePoint(2)] as never;
    await opsFor().refreshStatsByCollection(COLLECTION);

    expect(statsCache.load(COLLECTION)?.recipes?.areaTags).toEqual([
      { paths: ["src/area0/**"], tags: ["tag_0"] },
      { paths: ["src/area2/**"], tags: ["tag_2"] },
    ]);
  });

  it("stores area tags without thresholds, and embeds nothing, under 8 recipes", async () => {
    points = recipePoints(7);
    await opsFor().refreshStatsByCollection(COLLECTION);

    const recipes = statsCache.load(COLLECTION)?.recipes;
    expect(recipes?.areaTags).toHaveLength(7);
    expect(recipes).not.toHaveProperty("calibration");
    expect(embedder.batchSizes).toEqual([]);
  });

  it("ignores points that are not recipes, such as the indexing marker", async () => {
    points = [...recipePoints(8), { payload: { _type: "indexing_metadata" }, vector: [0, 0, 1] }] as never;
    await opsFor().refreshStatsByCollection(COLLECTION);

    expect(statsCache.load(COLLECTION)?.recipes?.calibration?.recipeCount).toBe(8);
  });

  describe("a review-only recipe", () => {
    const reviewOnly = recipePoint(90, { when: [], whenOnReview: ["the diff adds a table"], tags: ["review_only"] });

    it("changes neither the thresholds, the line vectors, the digest nor the area tags of the others", async () => {
      await opsFor().refreshStatsByCollection(COLLECTION);
      const without = statsCache.load(COLLECTION);
      points = [reviewOnly, ...recipePoints(10)] as never;
      await opsFor().refreshStatsByCollection(COLLECTION);
      const withOne = statsCache.load(COLLECTION);

      expect(without?.recipes?.calibration).toBeDefined();
      expect(withOne?.recipes).toEqual(without?.recipes);
      expect(withOne?.recipeCalibrationDigest).toBe(without?.recipeCalibrationDigest);
      expect(embedder.batchSizes).toHaveLength(1);
    });

    it("does not count toward the recipes thresholds need", async () => {
      points = [reviewOnly, ...recipePoints(7)] as never;
      await opsFor().refreshStatsByCollection(COLLECTION);

      expect(statsCache.load(COLLECTION)?.recipes).not.toHaveProperty("calibration");
      expect(embedder.batchSizes).toEqual([]);
    });
  });

  describe("repeated refreshes", () => {
    it("does not embed again when nothing changed, also from another process", async () => {
      await opsFor().refreshStatsByCollection(COLLECTION);
      const first = statsCache.load(COLLECTION)?.recipes;
      await opsFor().refreshStatsByCollection(COLLECTION);

      expect(embedder.batchSizes).toHaveLength(1);
      expect(statsCache.load(COLLECTION)?.recipes).toEqual(first);
    });

    it("computes again what a run stored without line vectors, under the same digest", async () => {
      await opsFor().refreshStatsByCollection(COLLECTION);
      const full = statsCache.load(COLLECTION);
      if (!full?.recipes) throw new Error("the first refresh must store recipe stats");
      const { whenVectors: _dropped, ...recipes } = full.recipes;
      statsCache.save(COLLECTION, { ...full, recipes }, full.payloadFieldKeys);
      await opsFor().refreshStatsByCollection(COLLECTION);

      expect(embedder.batchSizes).toHaveLength(2);
      expect(statsCache.load(COLLECTION)?.recipes).toEqual(full.recipes);
    });

    it("stores no vectors when the thresholds are dropped", async () => {
      await opsFor().refreshStatsByCollection(COLLECTION);
      points[0] = recipePoint(0, { when: ["another situation"] });
      embedder.failure = new Error("provider down");
      await opsFor().refreshStatsByCollection(COLLECTION);

      expect(statsCache.load(COLLECTION)?.recipes).not.toHaveProperty("whenVectors");
    });

    it("an incremental run with no changed file keeps both and embeds nothing", async () => {
      const collection = resolveCollectionName(process.cwd());
      await opsFor().refreshStatsByCollection(collection);
      const first = statsCache.load(collection);
      const writes = vi.spyOn(statsCache, "save");
      await opsFor().run(process.cwd());

      expect(writes).toHaveBeenCalled();
      expect(first?.recipes?.calibration).toBeDefined();
      expect(statsCache.load(collection)?.recipes).toEqual(first?.recipes);
      expect(embedder.batchSizes).toHaveLength(1);
    });

    it("embeds once for two refreshes that overlap", async () => {
      const ops = opsFor();
      await Promise.all([ops.refreshStatsByCollection(COLLECTION), ops.refreshStatsByCollection(COLLECTION)]);

      expect(embedder.batchSizes).toHaveLength(1);
      expect(statsCache.load(COLLECTION)?.recipes?.calibration).toBeDefined();
    });

    it.each([
      ["a when line", () => (points[0] = recipePoint(0, { when: ["another situation"] }) as never)],
      ["the stored document vectors", () => (points[0].vector = [0, 1, 0])],
      [
        "the path a recipe is stored under",
        () => ((points[0].payload as { relativePath: string }).relativePath = "moved.md"),
      ],
      ["the model name", () => (embedder.model = "bge")],
    ])("recomputes after a change of %s", async (_, change) => {
      await opsFor().refreshStatsByCollection(COLLECTION);
      const before = statsCache.load(COLLECTION);
      change();
      await opsFor().refreshStatsByCollection(COLLECTION);

      expect(embedder.batchSizes).toHaveLength(2);
      expect(statsCache.load(COLLECTION)?.recipeCalibrationDigest).not.toBe(before?.recipeCalibrationDigest);
    });

    it("recomputes when only the embedding identity changed, such as a query prefix", async () => {
      await opsFor("recipes", "identity-1").refreshStatsByCollection(COLLECTION);
      await opsFor("recipes", "identity-2").refreshStatsByCollection(COLLECTION);

      expect(embedder.batchSizes).toHaveLength(2);
    });
  });

  describe("when the thresholds cannot be computed", () => {
    it("keeps the signal stats and the area tags, and logs", async () => {
      embedder.failure = new Error("provider down");
      await opsFor().refreshStatsByCollection(COLLECTION);

      const stats = statsCache.load(COLLECTION);
      expect(stats?.distributions).toBeDefined();
      expect(stats?.recipes?.areaTags).toHaveLength(10);
      expect(stats?.recipes).not.toHaveProperty("calibration");
      expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("recipe"), embedder.failure);
    });

    it("drops the thresholds of the previous recipes instead of keeping them", async () => {
      await opsFor().refreshStatsByCollection(COLLECTION);
      expect(statsCache.load(COLLECTION)?.recipes?.calibration).toBeDefined();

      points[0] = recipePoint(0, { when: ["another situation"] });
      embedder.failure = new Error("provider down");
      await opsFor().refreshStatsByCollection(COLLECTION);

      const stats = statsCache.load(COLLECTION);
      expect(stats?.recipes).not.toHaveProperty("calibration");
      expect(stats?.recipeCalibrationDigest).toBeUndefined();
    });

    it("keeps thresholds that are still valid while the provider is down", async () => {
      await opsFor().refreshStatsByCollection(COLLECTION);
      const { calibration } = statsCache.load(COLLECTION)?.recipes ?? {};
      embedder.failure = new Error("provider down");
      await opsFor().refreshStatsByCollection(COLLECTION);

      expect(calibration).toBeDefined();
      expect(statsCache.load(COLLECTION)?.recipes?.calibration).toEqual(calibration);
    });

    it("tries again on the next refresh of the same run", async () => {
      const ops = opsFor();
      embedder.failure = new Error("provider down");
      await ops.refreshStatsByCollection(COLLECTION);
      embedder.failure = undefined;
      await ops.refreshStatsByCollection(COLLECTION);

      expect(statsCache.load(COLLECTION)?.recipes?.calibration).toBeDefined();
    });

    it("stores no thresholds when the vectors are not of one width", async () => {
      points[3].vector = [1, 0];
      await opsFor().refreshStatsByCollection(COLLECTION);

      expect(statsCache.load(COLLECTION)?.recipes?.areaTags).toHaveLength(10);
      expect(statsCache.load(COLLECTION)?.recipes).not.toHaveProperty("calibration");
    });
  });

  it.each([undefined, "docs"])("a collection of type %s gets no recipes field and no extra call", async (type) => {
    const load = vi.spyOn(statsCache, "load");
    // `undefined` would fall back to the parameter default, hence the empty string.
    await opsFor(type ?? "").refreshStatsByCollection(COLLECTION);

    expect(load).not.toHaveBeenCalled();
    expect(statsCache.load(COLLECTION)).not.toHaveProperty("recipes");
    expect(embedder.batchSizes).toEqual([]);
    // The stats payload scroll and the score background's vector sample, as before.
    expect(scroll).toHaveBeenCalledTimes(2);
  });
});
