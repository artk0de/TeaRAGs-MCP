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
  /** Similarity with the intent; `scoreRecipes` puts it on the scale of the collection's thresholds. */
  score: number;
  /** Set when a calibrated collection holds no `when` vectors of the recipe: the score is its document's alone. */
  documentOnly?: boolean;
  /** The recipe's `when` line closest to what was asked; absent when the collection stores no line vectors of it. */
  closestWhen?: string;
}

/** `rest`: below the lower threshold — listed only for a reader that chooses by the rules themselves. */
export type RecipeZone = "confident" | "possible" | "rest";

export interface ZonedRecipe extends RecipeCandidate {
  zone: RecipeZone;
  /**
   * Where the score stands on its collection's scale: 0 at the lower threshold,
   * 1 at the upper one. A `possible` recipe reaches 1 or more when only its lead
   * over the second best falls short; a `rest` recipe stands below 0.
   */
  position: number;
}

/**
 * One collection's candidates in the zones its thresholds put them in; those
 * below `possible` are dropped, or kept as `rest` with `keepRest`. Takes every recipe of the collection, before any
 * area or tag filter: a rival the request filters out still shows the intent to
 * be ambiguous. At most one recipe is `confident` — the best one, when it leads
 * every other by the margin.
 */
export function zoneRecipes(
  candidates: readonly RecipeCandidate[],
  calibration: RecipeCalibration | undefined,
  { keepRest = false }: { keepRest?: boolean } = {},
): ZonedRecipe[] {
  if (calibration === undefined) return uncalibratedZones(candidates);
  const { possible, confident, margin } = calibration;
  const [best = 0, second = -Infinity] = candidates.map(({ score }) => score).sort((a, b) => b - a);
  const bestLeads = best > second && best - second >= margin;
  const span = confident - possible;
  const zoneOf = ({ score, documentOnly }: RecipeCandidate): RecipeZone => {
    if (score < possible) return "rest";
    return bestLeads && score === best && score >= confident && !documentOnly ? "confident" : "possible";
  };
  return candidates
    .filter(({ score }) => keepRest || score >= possible)
    .map((candidate) => ({
      ...candidate,
      zone: zoneOf(candidate),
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
