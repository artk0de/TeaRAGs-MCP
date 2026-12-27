/**
 * Stats of one recipes collection, built by the stats refresh of an index run
 * (bd tea-rags-mcp-hyp8y): the area tags of its recipes, and the similarity
 * thresholds `find_recipe` classifies an intent with, together with the vectors
 * of the `when` lines, which it scores the intent against.
 *
 * The refresh fires more than once per run, and an unchanged run fires it too,
 * so both are kept under a digest of everything they were computed from: the
 * calibration rule, the recipes' paths, their `when` lines and stored document
 * vectors, the model and the embedding identity. The vectors alone cover a changed model, pooling or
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
import { isReviewOnlyRecipe } from "../../../contracts/recipe-review-only.js";
import { recipeScoreScaleOf, type RecipeScoreScale } from "../../../contracts/recipe-score-scale.js";
import type { RecipeAreaTags, RecipePayload } from "../../../contracts/types/recipe.js";
import type { CollectionSignalStats } from "../../../contracts/types/trajectory.js";
import { encodeVector } from "../../../primitives/math/index.js";
import {
  computeRecipeCalibration,
  MIN_CALIBRATED_RECIPES,
  RECIPE_CALIBRATION_RULE,
  recipeNullScores,
} from "./recipe-calibration.js";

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
  relativePath: string;
  when: string[];
  vector: number[];
}

export class RecipeStatsBuilder {
  /** The latest computation, shared by refreshes that overlap. */
  private latest?: { digest: string; scale: Promise<RecipeScoreScale | undefined> };

  constructor(private readonly deps: RecipeStatsBuilderDeps) {}

  /**
   * `persisted` — the stats this collection's cache holds now. Its thresholds
   * and line vectors are returned only while their digest still matches; what
   * cannot be computed is left out, never carried over from another state.
   */
  async build(
    collectionName: string,
    points: readonly { payload: Record<string, unknown> }[],
    persisted: RecipeSignalStats | null,
  ): Promise<RecipeSignalStats> {
    const recipes = points.flatMap(({ payload }) => scoredRecipeOf(payload) ?? []);
    const areaTags: RecipeAreaTags[] = recipes
      .filter(({ tags }) => tags.length > 0)
      .map(({ paths, tags }) => ({ paths, tags }));
    if (recipes.length < MIN_CALIBRATED_RECIPES) return { recipes: { areaTags } };

    try {
      const indexed = await this.readRecipes(collectionName);
      const digest = this.digestOf(indexed);
      const scale =
        (persisted?.recipeCalibrationDigest === digest ? recipeScoreScaleOf(persisted.recipes) : undefined) ??
        (await this.calibrateOnce(digest, indexed));
      if (scale) return { recipes: { ...scale, areaTags }, recipeCalibrationDigest: digest };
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
        const recipe = scoredRecipeOf(point.payload);
        const vector = denseVectorOf(point.vector);
        const { relativePath } = point.payload;
        if (recipe && vector && typeof relativePath === "string") {
          indexed.push({ relativePath, when: recipe.when, vector });
        }
      }
    }
    return indexed;
  }

  private digestOf(recipes: readonly IndexedRecipe[]): string {
    const { embeddingIdentity = null, embeddings } = this.deps;
    const inputs = [RECIPE_CALIBRATION_RULE, embeddingIdentity, embeddings.getModel(), recipes];
    return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
  }

  private async calibrateOnce(
    digest: string,
    recipes: readonly IndexedRecipe[],
  ): Promise<RecipeScoreScale | undefined> {
    if (this.latest?.digest === digest) return this.latest.scale;
    const latest = { digest, scale: this.calibrate(recipes) };
    this.latest = latest;
    try {
      return await latest.scale;
    } catch (error) {
      // Not remembered: the next refresh tries the provider again.
      if (this.latest === latest) this.latest = undefined;
      throw error;
    }
  }

  private async calibrate(recipes: readonly IndexedRecipe[]): Promise<RecipeScoreScale | undefined> {
    const lines = recipes.flatMap(({ when }, recipeIndex) => when.map((text) => ({ recipeIndex, text })));
    const vectors = await this.embedAsQueries(lines.map(({ text }) => text));
    const lineVectors = lines.map(({ recipeIndex }, i) => ({ recipeIndex, vector: vectors[i] ?? [] }));
    const nullScores = recipeNullScores(
      lineVectors,
      recipes.map(({ vector }) => vector),
    );
    // A width mismatch scores NaN, which would sort into an arbitrary threshold.
    if (!nullScores.flat().every(Number.isFinite)) return undefined;
    const calibration = computeRecipeCalibration(nullScores, recipes.length);
    if (!calibration) return undefined;
    const whenVectors: RecipeScoreScale["whenVectors"] = {};
    for (const { recipeIndex, vector } of lineVectors) {
      (whenVectors[recipes[recipeIndex].relativePath] ??= []).push(encodeVector(vector));
    }
    return { calibration, whenVectors };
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

/**
 * The recipe an intent is scored against. Undefined for a point that is no
 * recipe, such as the indexing marker, and for a review-only one: its document
 * would shift the thresholds of the others, and its tags would send an agent to
 * a lookup that does not return it.
 */
function scoredRecipeOf(payload: Record<string, unknown>): RecipePayload | undefined {
  const recipe = payload.recipe as RecipePayload | undefined;
  return recipe === undefined || isReviewOnlyRecipe(recipe) ? undefined : recipe;
}
