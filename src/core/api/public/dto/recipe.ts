/** `find_recipe`: the project's rule for the task an agent is about to do (bd tea-rags-mcp-hyp8y.1.8). */

import type { RecipeLookupMode, RecipeMode } from "../../../contracts/types/recipe.js";

export interface FindRecipeRequest {
  project?: string;
  path?: string;
  /** Recipes collections by name; absent → every one the project has. */
  collection?: string | string[];
  /** What the agent is about to do, in task words. Required unless `tag` is given; not used in review. */
  intent?: string;
  /** Lists the recipes carrying the tag, or narrows an intent to them. */
  tag?: string;
  /**
   * File or directory about to change. With `intent` the answer lists the rules of its area for the agent to choose from.
   * In review: required, the changed file or a list of them, which no other mode takes; the tree need not hold them.
   */
  relativePath?: string | string[];
  /**
   * The kind of change; recipes for the other kind are withheld. Absent → read off
   * `relativePath` in the addressed tree: a file it holds = `edit`, one it lacks =
   * `create`, a directory = either. `review` → the recipes a reviewer must check
   * for the changed files, with no embedding.
   */
  mode?: RecipeLookupMode;
  /** Default 3, in review every one; with `intent` and `relativePath` 10 by the intent plus the rules of the component itself, which an explicit limit leaves out. */
  limit?: number;
}

/** `confident`: the recipe applies and no other of its collection comes close. `possible`: offered, the agent decides; a tag listing and a review are always this. */
export type RecipeMatch = "confident" | "possible" | "none";

/** `noReviewCondition`: recipes cover the reviewed files, and none of them tells a reviewer when to check it. */
export type NoRecipeReason = "noRecipeCollections" | "belowThreshold" | "outOfArea" | "otherMode" | "noReviewCondition";

export interface RecipeAnswer {
  relativePath: string;
  collection: string;
  /** The rule in one sentence. Absent in review: `whenOnReview` decides there, and the recipe file holds the rule. */
  what?: string;
  /** When the rule must be applied: one true line is enough. Only on the list for a `relativePath`. */
  when?: string[];
  /** What a diff shows when the rule must be checked: one true line is enough. Only in review. */
  whenOnReview?: string[];
  /** The reviewed files the rule governs. Only in review. */
  fileCount?: number;
  /** Their paths, absent when there are more than three. Only in review. */
  files?: string[];
  /** The only kind of change the rule governs. Only in review, where the kind of each file is unknown. */
  mode?: RecipeMode;
  /** Absent, like `paths`, on the list for a `relativePath` and in review. */
  tags?: string[];
  paths?: string[];
  /** The file after its frontmatter; only on the first recipe, when it alone is confident and the tree holds its file. */
  body?: string;
}

export interface FindRecipeResult {
  match: RecipeMatch;
  /**
   * With `intent` and `relativePath`: the rules of that area, best first, whatever
   * their score, then the rules of the changed component itself; `match` speaks of the first. In review: every
   * rule with a condition for a reviewer, the narrowest area first. Otherwise the best zone's recipes only.
   */
  recipes: RecipeAnswer[];
  /** Why nothing answered; only with `match: "none"`. */
  reason?: NoRecipeReason;
  /** The kind of change answered for; only when recipes of the area were withheld as rules for the other kind. */
  appliedMode?: RecipeMode;
  /** Recipes that cover a reviewed file and have no condition for a reviewer, so they are not listed. Only in review. */
  withoutReviewCondition?: number;
  /** `false` when a searched collection has no thresholds, so its recipes are `possible` at best. */
  calibrated?: false;
  /** Tags to retry with, most frequent first; absent on a confident answer. */
  tags?: string[];
}
