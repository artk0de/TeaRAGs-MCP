/** `find_recipe`: the project's rule for the task an agent is about to do (bd tea-rags-mcp-hyp8y.1.8). */

import type { RecipeMode } from "../../../contracts/types/recipe.js";

export interface FindRecipeRequest {
  project?: string;
  path?: string;
  /** Recipes collections by name; absent → every one the project has. */
  collection?: string | string[];
  /** What the agent is about to do, in task words. Required unless `tag` is given. */
  intent?: string;
  /** Lists the recipes carrying the tag, or narrows an intent to them. */
  tag?: string;
  /** File or directory about to change. With `intent` the answer lists the rules of its area for the agent to choose from. */
  relativePath?: string;
  /**
   * The kind of change; recipes for the other kind are withheld. Absent → read off
   * `relativePath` in the addressed tree: a file it holds = `edit`, one it lacks =
   * `create`, a directory = either.
   */
  mode?: RecipeMode;
  /** Default 3; with `intent` and `relativePath` 10 by the intent plus the rules of the component itself, which an explicit limit leaves out. */
  limit?: number;
}

/** `confident`: the recipe applies and no other of its collection comes close. `possible`: offered, the agent decides; a tag listing is always this. */
export type RecipeMatch = "confident" | "possible" | "none";

export type NoRecipeReason = "noRecipeCollections" | "belowThreshold" | "outOfArea" | "otherMode";

export interface RecipeAnswer {
  relativePath: string;
  collection: string;
  what: string;
  /** When the rule must be applied: one true line is enough. Only on the list for a `relativePath`. */
  when?: string[];
  /** Absent, like `paths`, on the list for a `relativePath`: every rule there covers it. */
  tags?: string[];
  paths?: string[];
  /** The file after its frontmatter; only on the first recipe, when it alone is confident and the tree holds its file. */
  body?: string;
}

export interface FindRecipeResult {
  match: RecipeMatch;
  /**
   * With `intent` and `relativePath`: the rules of that area, best first, whatever
   * their score, then the rules of the changed component itself; `match` speaks of the first. Otherwise the best zone's recipes only.
   */
  recipes: RecipeAnswer[];
  /** Why nothing answered; only with `match: "none"`. */
  reason?: NoRecipeReason;
  /** The kind of change answered for; only when recipes of the area were withheld as rules for the other kind. */
  appliedMode?: RecipeMode;
  /** `false` when a searched collection has no thresholds, so its recipes are `possible` at best. */
  calibrated?: false;
  /** Tags to retry with, most frequent first; absent on a confident answer. */
  tags?: string[];
}
