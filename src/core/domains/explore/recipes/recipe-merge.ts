import { recipeAreaDepth } from "./recipe-area.js";
import type { ZonedRecipe } from "./recipe-zones.js";

/**
 * One ranked list of several collections' zoned recipes: `confident` first,
 * then the position on the collection's own thresholds, then the narrower area.
 * The zone goes first because a recipe held back by its lead can stand higher on
 * its scale than another collection's `confident` one. Equal recipes keep the order they were given in.
 */
export function mergeZonedRecipes(perCollection: readonly (readonly ZonedRecipe[])[]): ZonedRecipe[] {
  return perCollection
    .flat()
    .sort(
      (a, b) =>
        zoneRank(a) - zoneRank(b) ||
        b.position - a.position ||
        recipeAreaDepth(b.recipe.paths) - recipeAreaDepth(a.recipe.paths),
    );
}

function zoneRank({ zone }: ZonedRecipe): number {
  return zone === "confident" ? 0 : 1;
}
