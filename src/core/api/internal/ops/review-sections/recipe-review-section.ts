/**
 * The `recipeReview` review section (epic bd tea-rags-mcp-hyp8y): the project
 * recipes the change has to be checked against. A recipe is listed when it has
 * a condition for a reviewer, its area covers a changed file and its `mode`
 * fits what the change does to that file. Whether a condition holds, and
 * whether the rule was followed, is the reviewer's to judge from the diff.
 */

import {
  selectRecipesForReview,
  summarizeGovernedFiles,
  type ReviewedFile,
} from "../../../../domains/explore/index.js";
import type { RecipeReviewSectionPayload, ReviewSectionEnvelope } from "../../../public/dto/review.js";
import { readReviewRecipes, recipeSectionContract } from "./review-recipes-read.js";
import type { ReviewSectionProvider } from "./review-section-provider.js";

type RecipeReviewAnswer = Partial<RecipeReviewSectionPayload> & Partial<ReviewSectionEnvelope>;

export const recipeReviewSectionProvider: ReviewSectionProvider = {
  id: "recipeReview",
  ...recipeSectionContract,

  run: async (context): Promise<RecipeReviewAnswer> => {
    const { recipeCollections = [], scope, treePathExists } = context;
    const { recipes, envelope } = await readReviewRecipes(context);
    if (envelope.built === false) return envelope;

    const files = scope.files
      .filter((relPath) => !recipeCollections.some(({ admits }) => admits(relPath)))
      // A listed file the change deleted has nothing left to check.
      .filter((relPath) => treePathExists?.(relPath) ?? true)
      .map(
        (relPath): ReviewedFile => ({
          relativePath: relPath,
          mode: scope.addedFiles?.has(relPath) ? "create" : "edit",
        }),
      );
    const { selected, withoutReviewCondition } = selectRecipesForReview(recipes, files);
    return {
      rows: selected.map(({ recipe: { relativePath, recipe }, files: governed }) => ({
        recipe: relativePath,
        whenOnReview: recipe.whenOnReview ?? [],
        ...summarizeGovernedFiles(governed),
      })),
      total: selected.length,
      withoutReviewCondition,
      ...envelope,
    };
  },
};
