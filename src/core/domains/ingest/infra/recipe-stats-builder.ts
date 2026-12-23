/**
 * Stats of one recipes collection, built by the stats refresh of an index run
 * (bd tea-rags-mcp-hyp8y): the area tags of its recipes, and the similarity
 * thresholds `find_recipe` classifies an intent with.
 *
 * The refresh fires more than once per run, and an unchanged run fires it too,
 * so the thresholds are kept under a digest of everything they were computed
 * from: the `when` lines, the stored document vectors, the model and the
 * embedding identity. The vectors alone cover a changed model, pooling or
 * document prefix, whatever the config says; the query prefix leaves them
 * untouched, which is why the identity is part of it.
 */

import { createHash } from "node:crypto";

import {
  queryEmbeddingProvider,
  READ_PATH_EMBEDDING_RECOVERY_WAIT_MS,
  type EmbeddingProvider,
} from "../../../adapters/embeddings/base.js";
import { denseVectorOf } from "../../../adapters/qdrant/dense-vector.js";
import type { QdrantPointReader } from "../../../adapters/qdrant/ports.js";
import type { RecipeAreaTags, RecipeCalibration, RecipePayload } from "../../../contracts/types/recipe.js";
import type { CollectionSignalStats } from "../../../contracts/types/trajectory.js";
import { computeRecipeCalibration, MIN_CALIBRATED_RECIPES, recipeNullScores } from "./recipe-calibration.js";

/** `when` lines per embedding call — 96 texts is the smallest per-request cap among the providers (Cohere). */
const WHEN_LINE_BATCH_SIZE = 96;

/** The recipe part of the stats cache. */
export type RecipeSignalStats = Pick<CollectionSignalStats, "recipes" | "recipeCalibrationDigest">;

export interface RecipeStatsBuilderDeps {
  qdrant: Pick<QdrantPointReader, "scrollWithVectors">;
  embeddings: EmbeddingProvider;
  /** Changes with every embedding setting that can move a query vector; absent → the model name stands alone. */
  embeddingIdentity?: string;
}

interface IndexedRecipe {
  when: string[];
  vector: number[];
}

export class RecipeStatsBuilder {
  /** The latest computation, shared by refreshes that overlap. */
  private latest?: { digest: string; calibration: Promise<RecipeCalibration | undefined> };

  constructor(private readonly deps: RecipeStatsBuilderDeps) {}

  /**
   * `persisted` — the stats this collection's cache holds now. Its thresholds
   * are returned only while their digest still matches; thresholds that cannot
   * be computed are left out, never carried over from another state.
   */
  async build(
    collectionName: string,
    points: readonly { payload: Record<string, unknown> }[],
    persisted: RecipeSignalStats | null,
  ): Promise<RecipeSignalStats> {
    const recipes = points.flatMap(({ payload }) => recipeOf(payload) ?? []);
    const areaTags: RecipeAreaTags[] = recipes
      .filter(({ tags }) => tags.length > 0)
      .map(({ paths, tags }) => ({ paths, tags }));
    if (recipes.length < MIN_CALIBRATED_RECIPES) return { recipes: { areaTags } };

    try {
      const indexed = await this.readRecipes(collectionName);
      const digest = this.digestOf(indexed);
      const calibration =
        (persisted?.recipeCalibrationDigest === digest ? persisted.recipes?.calibration : undefined) ??
        (await this.calibrateOnce(digest, indexed));
      if (calibration) return { recipes: { calibration, areaTags }, recipeCalibrationDigest: digest };
      console.error(`[StatsCache] No recipe thresholds for ${collectionName}: its scores are not comparable`);
    } catch (error) {
      console.error(`[StatsCache] Failed to compute the recipe thresholds of ${collectionName}:`, error);
    }
    return { recipes: { areaTags } };
  }

  private async readRecipes(collectionName: string): Promise<IndexedRecipe[]> {
    const indexed: IndexedRecipe[] = [];
    for await (const page of this.deps.qdrant.scrollWithVectors(collectionName)) {
      for (const point of page) {
        const recipe = recipeOf(point.payload);
        const vector = denseVectorOf(point.vector);
        if (recipe && vector) indexed.push({ when: recipe.when, vector });
      }
    }
    return indexed;
  }

  private digestOf(recipes: readonly IndexedRecipe[]): string {
    const inputs = [this.deps.embeddingIdentity ?? null, this.deps.embeddings.getModel(), recipes];
    return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
  }

  private async calibrateOnce(
    digest: string,
    recipes: readonly IndexedRecipe[],
  ): Promise<RecipeCalibration | undefined> {
    if (this.latest?.digest === digest) return this.latest.calibration;
    const latest = { digest, calibration: this.calibrate(recipes) };
    this.latest = latest;
    try {
      return await latest.calibration;
    } catch (error) {
      // Not remembered: the next refresh tries the provider again.
      if (this.latest === latest) this.latest = undefined;
      throw error;
    }
  }

  private async calibrate(recipes: readonly IndexedRecipe[]): Promise<RecipeCalibration | undefined> {
    const lines = recipes.flatMap(({ when }, recipeIndex) => when.map((text) => ({ recipeIndex, text })));
    const vectors = await this.embedAsQueries(lines.map(({ text }) => text));
    const nullScores = recipeNullScores(
      lines.map(({ recipeIndex }, i) => ({ recipeIndex, vector: vectors[i] ?? [] })),
      recipes.map(({ vector }) => vector),
    );
    // A width mismatch scores NaN, which would sort into an arbitrary threshold.
    return nullScores.every(Number.isFinite) ? computeRecipeCalibration(nullScores, recipes.length) : undefined;
  }

  /**
   * The way `find_recipe` embeds an intent, so a query prefix applies here too.
   * No recovery wait: a run must not sit out an outage for thresholds the next
   * refresh computes.
   */
  private async embedAsQueries(texts: readonly string[]): Promise<number[][]> {
    const provider = queryEmbeddingProvider(this.deps.embeddings);
    const vectors: number[][] = [];
    for (let start = 0; start < texts.length; start += WHEN_LINE_BATCH_SIZE) {
      const batch = await provider.embedBatch(texts.slice(start, start + WHEN_LINE_BATCH_SIZE), {
        maxRecoveryWaitMs: READ_PATH_EMBEDDING_RECOVERY_WAIT_MS,
      });
      vectors.push(...batch.map(({ embedding }) => embedding));
    }
    return vectors;
  }
}

/** Undefined for a point that is no recipe, such as the indexing marker. */
function recipeOf(payload: Record<string, unknown>): RecipePayload | undefined {
  return payload.recipe as RecipePayload | undefined;
}
