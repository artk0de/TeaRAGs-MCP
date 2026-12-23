/**
 * Similarity thresholds of one recipes collection, taken from the collection
 * itself (bd tea-rags-mcp-hyp8y). Every `when` line scored against every recipe
 * but its own is the null distribution: what a well-formed intent scores
 * against a rule that is not its answer. Pure — embedding the lines and
 * persisting the result belong to the index run.
 */

import type { RecipeCalibration } from "../../../contracts/types/recipe.js";
import { cosine } from "../../../primitives/math/index.js";
import { percentile } from "./collection-stats.js";

/** Under this many recipes the null distribution is too thin to place a threshold on. */
export const MIN_CALIBRATED_RECIPES = 8;

/**
 * Chance that at least one unrelated recipe of the collection reaches
 * `possible`. Near 1 on purpose: a `possible` recipe is only offered by its
 * `what` line, so the threshold must not lose a right one. The measured fixture
 * keeps all 71 right top-1 answers.
 */
const POSSIBLE_FAMILY_WISE_RATE = 0.99;

/**
 * The same chance for `confident`, where the recipe is delivered as the answer
 * and a wrong rule is worse than none. At 0.50 the fixture's targets also pass,
 * but 11 of 61 confident answers name the wrong recipe; at 0.25 none does. The
 * price is one extra read for the right answers that stay `possible`.
 */
const CONFIDENT_FAMILY_WISE_RATE = 0.25;

/** Cosine of each `when` line with every recipe except the one that owns the line. */
export function recipeNullScores(
  whenVectors: readonly { recipeIndex: number; vector: readonly number[] }[],
  recipeVectors: readonly (readonly number[])[],
): number[] {
  return whenVectors.flatMap(({ recipeIndex, vector }) =>
    recipeVectors.filter((_, index) => index !== recipeIndex).map((recipeVector) => cosine(vector, recipeVector)),
  );
}

/** Undefined when the collection has too few recipes, or no null scores, to calibrate on. */
export function computeRecipeCalibration(
  nullScores: readonly number[],
  recipeCount: number,
): RecipeCalibration | undefined {
  if (recipeCount < MIN_CALIBRATED_RECIPES || nullScores.length === 0) return undefined;
  const sorted = [...nullScores].sort((a, b) => a - b);
  return {
    possible: familyWiseThreshold(sorted, POSSIBLE_FAMILY_WISE_RATE, recipeCount),
    confident: familyWiseThreshold(sorted, CONFIDENT_FAMILY_WISE_RATE, recipeCount),
    recipeCount,
  };
}

/**
 * The score that at least one of `recipeCount` unrelated recipes reaches with
 * probability `rate` (Šidák): the null quantile at `(1 - rate)^(1/recipeCount)`.
 */
function familyWiseThreshold(sortedNullScores: number[], rate: number, recipeCount: number): number {
  return percentile(sortedNullScores, 100 * (1 - rate) ** (1 / recipeCount));
}
