/**
 * Every recipe of one recipes collection (bd tea-rags-mcp-hyp8y.1.10), read by
 * scroll: a recipe is one point whose payload carries its frontmatter, so no
 * vector and no embedding call is involved.
 */

import type { QdrantPointReader } from "../../../adapters/qdrant/ports.js";
import type { RecipePayload } from "../../../contracts/types/recipe.js";

const RECIPE_PAYLOAD_FIELDS = ["relativePath", "recipe"];

/** One recipe as its single indexed point carries it. */
export interface IndexedRecipe {
  relativePath: string;
  recipe: RecipePayload;
}

export async function readPayloadRecipes(
  qdrant: Pick<QdrantPointReader, "scrollPayloadPages">,
  collectionName: string,
): Promise<IndexedRecipe[]> {
  const recipes: IndexedRecipe[] = [];
  for await (const page of qdrant.scrollPayloadPages(collectionName, RECIPE_PAYLOAD_FIELDS)) {
    for (const { payload } of page) {
      // The collection's own metadata points hold neither field.
      if (typeof payload.relativePath !== "string" || payload.recipe === undefined) continue;
      recipes.push({ relativePath: payload.relativePath, recipe: payload.recipe as RecipePayload });
    }
  }
  return recipes;
}
