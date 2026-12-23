/** `find_recipe`: the project's rule for the task an agent is about to do (bd tea-rags-mcp-hyp8y.1.8). */

import type { RecipeStrength } from "../../../contracts/types/recipe.js";

export interface FindRecipeRequest {
  project?: string;
  path?: string;
  /** Recipes collections by name; absent → every one the project has. */
  collection?: string | string[];
  /** What the agent is about to do, in task words. Required unless `tag` is given. */
  intent?: string;
  /** Lists the recipes carrying the tag, or narrows an intent to them. */
  tag?: string;
  /** File or directory about to change: only recipes whose area covers it answer. */
  relativePath?: string;
  /** Default 3. */
  limit?: number;
}

/** `confident`: the recipe applies and no other of its collection comes close. `possible`: offered, the agent decides; a tag listing is always this. */
export type RecipeMatch = "confident" | "possible" | "none";

export type NoRecipeReason = "noRecipeCollections" | "belowThreshold" | "outOfArea";

export interface RecipeAnswer {
  relativePath: string;
  collection: string;
  what: string;
  strength: RecipeStrength;
  tags: string[];
  paths: string[];
  /** The file after its frontmatter; only on a single confident recipe whose file the tree holds. */
  body?: string;
}

export interface FindRecipeResult {
  match: RecipeMatch;
  /** Recipes of the best zone only: a confident answer is not mixed with possible ones. */
  recipes: RecipeAnswer[];
  /** Why nothing answered; only with `match: "none"`. */
  reason?: NoRecipeReason;
  /** `false` when a searched collection has no thresholds, so its recipes are `possible` at best. */
  calibrated?: false;
  /** Tags to retry with, most frequent first; absent on a confident answer. */
  tags?: string[];
}
