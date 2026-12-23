import type { RecipeCollectionStats } from "./types/recipe.js";

/** What scoring an intent against a calibrated recipes collection takes: thresholds and line vectors belong together. */
export type RecipeScoreScale = Required<Pick<RecipeCollectionStats, "calibration" | "whenVectors">>;

/** The scale persisted stats hold; undefined when a part is missing, which reads as an uncalibrated collection. */
export function recipeScoreScaleOf(stats: RecipeCollectionStats | undefined): RecipeScoreScale | undefined {
  const { calibration, whenVectors } = stats ?? {};
  if (!calibration || !whenVectors || !Number.isFinite(calibration.margin)) return undefined;
  return { calibration, whenVectors };
}
