/**
 * Similarity zones of `find_recipe` (bd tea-rags-mcp-hyp8y.1.8): each recipes
 * collection reads its own candidates by its own thresholds, so a zone and a
 * position are comparable across collections while a raw score is not.
 */

import type { RecipeCalibration, RecipePayload } from "../../../contracts/types/recipe.js";

/** One recipe scored against an intent. */
export interface RecipeCandidate {
  /** Declared name of the collection it lives in. */
  collection: string;
  relativePath: string;
  recipe: RecipePayload;
  /** Cosine similarity with the intent. */
  score: number;
}

export type RecipeZone = "confident" | "possible";

export interface ZonedRecipe extends RecipeCandidate {
  zone: RecipeZone;
  /** Where the score stands on its collection's scale: 0 at the lower threshold, 1 at the upper one. */
  position: number;
}

/** One collection's candidates in the zones its thresholds put them in; those below `possible` are dropped. */
export function zoneRecipes(
  candidates: readonly RecipeCandidate[],
  calibration: RecipeCalibration | undefined,
): ZonedRecipe[] {
  if (calibration === undefined) return uncalibratedZones(candidates);
  const { possible, confident } = calibration;
  const span = confident - possible;
  return candidates
    .filter(({ score }) => score >= possible)
    .map((candidate) => ({
      ...candidate,
      zone: candidate.score >= confident ? "confident" : "possible",
      position: span > 0 ? (candidate.score - possible) / span : 1,
    }));
}

/**
 * Without thresholds every candidate is `possible`: nothing separates it from
 * `none`. A fixed cosine floor would hold for one embedding model only, and the
 * calibration formula itself puts the lower threshold near the bottom of the
 * null distribution when recipes are few. Such a collection holds a handful of
 * recipes, and the request's limit bounds what is offered.
 *
 * The position is the rank within the collection, 0 and down: its scores order
 * its own recipes and place them behind every calibrated candidate.
 */
function uncalibratedZones(candidates: readonly RecipeCandidate[]): ZonedRecipe[] {
  const scores = [...new Set(candidates.map(({ score }) => score))].sort((a, b) => b - a);
  return candidates.map((candidate) => ({
    ...candidate,
    zone: "possible",
    position: 0 - scores.indexOf(candidate.score),
  }));
}
