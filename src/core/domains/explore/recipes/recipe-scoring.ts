import { recipeScoreScaleOf } from "../../../contracts/recipe-score-scale.js";
import type { RecipeCalibration, RecipeCollectionStats } from "../../../contracts/types/recipe.js";
import { cosine, decodeVector, recipeScore } from "../../../primitives/math/index.js";
import type { RecipeCandidate } from "./recipe-zones.js";

export interface ScoredRecipes {
  recipes: readonly RecipeCandidate[];
  /** Undefined when the collection is uncalibrated. */
  calibration: RecipeCalibration | undefined;
}

/**
 * One collection's recipes, scored so far by their document vectors, on the
 * scale its thresholds were computed on. An uncalibrated collection keeps the
 * document scores: they order its recipes, and nothing is compared with them.
 */
export function scoreRecipes(
  documentScored: readonly RecipeCandidate[],
  intentVector: readonly number[],
  stats: RecipeCollectionStats | undefined,
): ScoredRecipes {
  const scale = recipeScoreScaleOf(stats);
  if (!scale) return { recipes: documentScored, calibration: undefined };
  const { calibration, whenVectors } = scale;
  const recipes = documentScored.map((candidate) => {
    const lines = Object.hasOwn(whenVectors, candidate.relativePath) ? whenVectors[candidate.relativePath] : [];
    if (lines.length === 0) return { ...candidate, documentOnly: true };
    const lineVectors = lines.map(decodeVector);
    const similarities = lineVectors.map((line) => cosine(intentVector, line));
    return {
      ...candidate,
      score: recipeScore(candidate.score, intentVector, lineVectors),
      closestWhen: candidate.recipe.when.at(similarities.indexOf(Math.max(...similarities))),
    };
  });
  return { recipes, calibration };
}
