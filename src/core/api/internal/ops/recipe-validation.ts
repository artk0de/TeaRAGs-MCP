/**
 * One recipe file judged by the indexer's own parser, the verdict as a value —
 * behind `tea-rags recipes validate` (bd tea-rags-mcp-hyp8y). Pure: no index,
 * backend or config.
 */

import type { RecipePayload } from "../../../contracts/types/recipe.js";
import { RecipeFormatError } from "../../../domains/ingest/errors/index.js";
import { parseRecipe } from "../../../domains/ingest/pipeline/chunker/recipe/recipe-format.js";

export type RecipeValidationResult = { ok: true; recipe: RecipePayload } | { ok: false; field: string; reason: string };

/** `relativePath` is the project-relative, `/`-separated path the area is derived from. */
export function validateRecipeSource(source: string, relativePath: string): RecipeValidationResult {
  try {
    return { ok: true, recipe: parseRecipe(source, relativePath).payload };
  } catch (error) {
    if (!(error instanceof RecipeFormatError)) throw error;
    return { ok: false, field: error.field, reason: error.reason };
  }
}
