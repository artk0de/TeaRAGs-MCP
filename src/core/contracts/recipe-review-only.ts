import type { RecipePayload } from "./types/recipe.js";

/**
 * Whether the recipe speaks to a reviewer alone: it declares no `when` line, so
 * no lookup before coding returns it and no intent is scored against it.
 */
export function isReviewOnlyRecipe({ when }: Pick<RecipePayload, "when">): boolean {
  return when.length === 0;
}
