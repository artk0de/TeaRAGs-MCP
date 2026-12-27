/**
 * The recipes a review reads (epic bd tea-rags-mcp-hyp8y), shared by its two
 * recipe sections, `recipeTriggers` and `recipeReview`: they answer for the
 * same collections, so they agree on whether they are built and on which
 * collection gave none.
 */

import type { ReviewSectionEnvelope } from "../../../public/dto/review.js";
import type { IndexedRecipe } from "../../infra/payload-recipe-reader.js";
import type { ReviewRecipeSource, ReviewSectionProvider } from "./review-section-provider.js";

const NO_RECIPE_COLLECTION = "the project has no collection of type recipes";
const NOT_INDEXED = "not indexed";

/** What both sections answer the review orchestration before they run. */
export const recipeSectionContract: Pick<ReviewSectionProvider, "judgesWholeChange" | "isInDefaultSet" | "isBuilt"> = {
  judgesWholeChange: true,

  isInDefaultSet: ({ recipeCollections = [] }) => recipeCollections.length > 0,

  isBuilt: ({ recipeCollections = [], readRecipes }) => {
    if (recipeCollections.length === 0) return { built: false, reason: NO_RECIPE_COLLECTION };
    if (readRecipes === undefined) return { built: false, reason: "recipe reader not wired" };
    if (recipeCollections.some(({ collectionName }) => collectionName !== undefined)) return { built: true };
    return { built: false, reason: recipeCollections.map(({ name }) => `${name}: ${NOT_INDEXED}`).join("; ") };
  },
};

/** The recipes of every readable collection, one per recipe file, or why none could be read. */
export async function readReviewRecipes({ recipeCollections = [], readRecipes }: ReviewRecipeSource): Promise<{
  recipes: IndexedRecipe[];
  /** `built: false` when no collection gave its recipes; a `reason` alone names the ones that did not. */
  envelope: Partial<ReviewSectionEnvelope>;
}> {
  const recipesByPath = new Map<string, IndexedRecipe>();
  const gaps: string[] = [];
  const reads = await Promise.allSettled(
    recipeCollections.map(async ({ collectionName }) =>
      collectionName === undefined || readRecipes === undefined ? undefined : readRecipes(collectionName),
    ),
  );
  reads.forEach((read, index) => {
    const { name } = recipeCollections[index];
    if (read.status === "rejected") {
      gaps.push(`${name}: ${read.reason instanceof Error ? read.reason.message : String(read.reason)}`);
    } else if (read.value === undefined) {
      gaps.push(`${name}: ${NOT_INDEXED}`);
    } else {
      for (const indexed of read.value) recipesByPath.set(indexed.relativePath, indexed);
    }
  });
  const recipes = [...recipesByPath.values()];
  if (gaps.length === recipeCollections.length) return { recipes, envelope: { built: false, reason: gaps.join("; ") } };
  return { recipes, envelope: gaps.length > 0 ? { reason: `not built for ${gaps.join("; ")}` } : {} };
}

/** The source reading each collection once, however many sections ask. Made anew per review, so nothing it holds goes stale. */
export function shareRecipeReads({ recipeCollections, readRecipes }: ReviewRecipeSource): ReviewRecipeSource {
  if (readRecipes === undefined) return { recipeCollections };
  const reads = new Map<string, ReturnType<typeof readRecipes>>();
  return {
    recipeCollections,
    readRecipes: async (collectionName) => {
      const read = reads.get(collectionName) ?? readRecipes(collectionName);
      reads.set(collectionName, read);
      return read;
    },
  };
}
