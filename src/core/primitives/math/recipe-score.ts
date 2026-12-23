/**
 * The score of one recipe against an intent. One function for both sides: the
 * index run scores `when` lines with it to place the thresholds, `find_recipe`
 * scores intents with it to compare against them.
 */

import { cosine } from "./vector-math.js";

/**
 * Mean of the intent's similarity with the recipe's document and with the
 * closest of its `when` lines, embedded as queries. Without lines the document
 * similarity stands alone. Vectors of one width are the caller's contract, as
 * for `cosine`.
 */
export function recipeScore(
  documentCosine: number,
  intentVector: readonly number[],
  whenVectors: readonly (readonly number[])[],
): number {
  if (whenVectors.length === 0) return documentCosine;
  return (documentCosine + Math.max(...whenVectors.map((line) => cosine(intentVector, line)))) / 2;
}
