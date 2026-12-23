/**
 * Similarity thresholds of one recipes collection, taken from the collection
 * itself (bd tea-rags-mcp-hyp8y). Every `when` line scored against every recipe
 * but its own is the null distribution: what a well-formed intent scores
 * against a rule that is not its answer. The gap between a line's two best
 * scores is the lead one wrong recipe has over another by chance. Pure — embedding the lines and
 * persisting the result belong to the index run.
 */

import type { RecipeCalibration } from "../../../contracts/types/recipe.js";
import { cosine, recipeScore } from "../../../primitives/math/index.js";
import { percentile } from "./collection-stats.js";

/**
 * Names the rule below — score, rates and margin quantile. Part of the digest
 * thresholds are kept under, so change it with the rule: persisted thresholds
 * are then computed again instead of carried over.
 */
export const RECIPE_CALIBRATION_RULE = "document+best-line/0.99/0.50/margin-0.80";

/** Under this many recipes the null distribution is too thin to place a threshold on. */
export const MIN_CALIBRATED_RECIPES = 8;

/**
 * Chance that at least one unrelated recipe of the collection reaches
 * `possible`. Near 1 on purpose: a `possible` recipe is only offered by its
 * `what` line, so the threshold must not lose a right one.
 */
const POSSIBLE_FAMILY_WISE_RATE = 0.99;

/**
 * The same chance for `confident`, where the recipe is delivered as the answer
 * and a wrong rule is worse than none. Even odds suffice because the margin
 * holds back the ambiguous intents: on held-out intents over 120 recipes the two
 * together give 66 right confident answers and 6 wrong ones.
 */
const CONFIDENT_FAMILY_WISE_RATE = 0.5;

/** Percentile of the lines' gaps taken as the margin: the lead 4 of 5 wrong answers do not have. */
const MARGIN_PERCENTILE = 80;

/** Scores of each `when` line, one row per line, against every recipe except the one that owns it. */
export function recipeNullScores(
  whenVectors: readonly { recipeIndex: number; vector: readonly number[] }[],
  recipeVectors: readonly (readonly number[])[],
): number[][] {
  const recipes = recipeVectors.map((documentVector, index) => ({
    index,
    documentVector,
    lines: whenVectors.filter(({ recipeIndex }) => recipeIndex === index).map(({ vector }) => vector),
  }));
  return whenVectors.map(({ recipeIndex, vector }) =>
    recipes
      .filter(({ index }) => index !== recipeIndex)
      .map(({ documentVector, lines }) => recipeScore(cosine(vector, documentVector), vector, lines)),
  );
}

/** Undefined when the collection has too few recipes, or no null scores, to calibrate on. */
export function computeRecipeCalibration(
  nullScoresByLine: readonly (readonly number[])[],
  recipeCount: number,
): RecipeCalibration | undefined {
  const sorted = ascending(nullScoresByLine.flat());
  if (recipeCount < MIN_CALIBRATED_RECIPES || sorted.length === 0) return undefined;
  return {
    possible: familyWiseThreshold(sorted, POSSIBLE_FAMILY_WISE_RATE, recipeCount),
    confident: familyWiseThreshold(sorted, CONFIDENT_FAMILY_WISE_RATE, recipeCount),
    margin: percentile(ascending(nullScoresByLine.map(leadOfBest)), MARGIN_PERCENTILE),
    recipeCount,
  };
}

function ascending(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

/** Gap between the best and the second best score of one line. */
function leadOfBest(scores: readonly number[]): number {
  const [best = 0, second = best] = ascending(scores).reverse();
  return best - second;
}

/**
 * The score that at least one of `recipeCount` unrelated recipes reaches with
 * probability `rate` (Šidák): the null quantile at `(1 - rate)^(1/recipeCount)`.
 */
function familyWiseThreshold(sortedNullScores: number[], rate: number, recipeCount: number): number {
  return percentile(sortedNullScores, 100 * (1 - rate) ** (1 / recipeCount));
}
