/**
 * The circumstance of a change (bd tea-rags-mcp-hyp8y.11): what happens to the
 * component itself, whatever the change is about. An intent names the subject
 * of a task ("refund part of an order") and so misses the rules that bind every
 * new or changed service. The path and the kind of change tell the rest, so the
 * server asks for them itself.
 */

import { recipeScoreScaleOf } from "../../../contracts/recipe-score-scale.js";
import type { RecipeCollectionStats, RecipeMode } from "../../../contracts/types/recipe.js";
import { cosine, decodeVector } from "../../../primitives/math/index.js";
import { namesDirectory } from "./recipe-area.js";
import type { RecipeCandidate } from "./recipe-zones.js";

/**
 * "a new service", "change an existing service": one text per kind of change for
 * every folder of the path, since only the project knows which of them names the
 * component. An unknown kind asks for both.
 */
export function changeCircumstancesOf(relativePath: string, mode: RecipeMode | undefined): string[] {
  const segments = relativePath.split("/");
  const folders = namesDirectory(relativePath) ? segments : segments.slice(0, -1);
  const nouns = new Set(folders.map(componentNounOf).filter((noun) => noun !== ""));
  return [...nouns].flatMap((noun) => [
    ...(mode === "edit" ? [] : [`a new ${noun}`]),
    ...(mode === "create" ? [] : [`change an existing ${noun}`]),
  ]);
}

/**
 * The recipes ordered by how much they are about the component: the mean
 * similarity of all their `when` lines with the folder that suits them best. The
 * mean, not the best line, because a rule for one situation also mentions the
 * component once. Empty for an uncalibrated collection: it is small enough for
 * the list by intent.
 */
export function rankRecipesByCircumstance(
  candidates: readonly RecipeCandidate[],
  circumstanceVectors: readonly (readonly number[])[],
  stats: RecipeCollectionStats | undefined,
): RecipeCandidate[] {
  const scale = recipeScoreScaleOf(stats);
  if (!scale || circumstanceVectors.length === 0) return [];
  return candidates
    .flatMap((candidate) => {
      const { relativePath, recipe } = candidate;
      const lines = Object.hasOwn(scale.whenVectors, relativePath)
        ? scale.whenVectors[relativePath].map(decodeVector)
        : [];
      if (lines.length === 0) return [];
      const [best] = circumstanceVectors
        .map((vector) => lines.map((line) => cosine(vector, line)))
        .map((similarities) => ({ similarities, score: meanOf(similarities) }))
        .sort((a, b) => b.score - a.score);
      const closest = best.similarities.indexOf(Math.max(...best.similarities));
      return [{ ...candidate, score: best.score, closestWhen: recipe.when.at(closest) }];
    })
    .sort((a, b) => b.score - a.score);
}

function meanOf(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** `orderLines`, `order-lines` → `order line`; `""` for a segment without letters. */
function componentNounOf(folder: string): string {
  const words = folder
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
  return /\p{L}/u.test(words) ? singularOf(words) : "";
}

function singularOf(words: string): string {
  return words
    .replace(/ies$/, "y")
    .replace(/(ch|sh|ss|x)es$/, "$1")
    .replace(/(?<![isu])s$/, "");
}
