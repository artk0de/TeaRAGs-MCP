/**
 * The recipes a change has to be checked against (epic bd tea-rags-mcp-hyp8y).
 * `find_recipe(mode: "review")` and the `recipeReview` section of
 * `review_changes` both answer from this one selection. It judges no
 * compliance: the reviewer reads the conditions and decides.
 */

import type { RecipeMode, RecipePayload } from "../../../contracts/types/recipe.js";
import { recipeAreaDepth, recipeCoversPath, recipeFitsMode } from "./recipe-area.js";

export interface ReviewedFile {
  relativePath: string;
  /** What the change does to the file; absent when unknown, which rules out nothing. */
  mode?: RecipeMode;
}

export interface RecipesForReview<T> {
  /** The narrowest area first, then by path; `files` are the reviewed ones the recipe governs. */
  selected: { recipe: T; files: string[] }[];
  /** Recipes that govern a reviewed file and give a reviewer no condition: left unlisted, never checked. */
  withoutReviewCondition: number;
}

/** A recipe that governs more files is told by their number: on a large change the names alone outgrow a tool answer. */
const NAMED_GOVERNED_FILES = 3;

/** How a review answer tells which reviewed files a recipe governs. */
export interface GovernedFilesSummary {
  /** The reviewed files the recipe governs. */
  fileCount: number;
  /** Their paths, absent when there are more than three. */
  files?: string[];
}

export function summarizeGovernedFiles(files: string[]): GovernedFilesSummary {
  return { fileCount: files.length, ...(files.length > NAMED_GOVERNED_FILES ? {} : { files }) };
}

export function selectRecipesForReview<T extends { relativePath: string; recipe: RecipePayload }>(
  recipes: readonly T[],
  files: readonly ReviewedFile[],
): RecipesForReview<T> {
  const covering = recipes
    .map((recipe) => ({ recipe, files: filesGovernedBy(recipe.recipe, files) }))
    .filter((row) => row.files.length > 0);
  const selected = covering
    .filter(({ recipe }) => recipe.recipe.whenOnReview !== undefined)
    .sort(
      ({ recipe: a }, { recipe: b }) =>
        recipeAreaDepth(b.recipe.paths) - recipeAreaDepth(a.recipe.paths) ||
        a.relativePath.localeCompare(b.relativePath),
    );
  return { selected, withoutReviewCondition: covering.length - selected.length };
}

function filesGovernedBy(recipe: RecipePayload, files: readonly ReviewedFile[]): string[] {
  return files
    .filter(({ relativePath, mode }) => recipeFitsMode(recipe, mode) && recipeCoversPath(recipe.paths, relativePath))
    .map(({ relativePath }) => relativePath);
}
