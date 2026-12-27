/**
 * Recipe contract (bd tea-rags-mcp-hyp8y): one markdown file of a collection of
 * type `recipes` is one recipe — a project rule keyed by the situation it
 * applies to. Ingest writes these shapes; search, `find_symbol` and
 * `review_changes` read them.
 */

/** The kind of change by its file: `create` adds the file, `edit` changes one that exists, a moved one included. */
export type RecipeMode = "create" | "edit";

/** What a rule is looked up for: a change about to be coded, or the review of one already made. */
export type RecipeLookupMode = RecipeMode | "review";

/** A trigger whose text varies, e.g. by a variable name: matched as a regular expression without flags. */
export interface RecipeTriggerPattern {
  regex: string;
}

/** A plain string is a code literal, whatever characters it holds. */
export type RecipeTrigger = string | RecipeTriggerPattern;

/** Payload key `recipe` of a recipe's single point. */
export interface RecipePayload {
  /** Up to 5 lines: the situation in the words of a task; `[]` for a review-only recipe. */
  when: string[];
  /** 1–5 lines: what a diff shows when a reviewer must check the rule. Absent → review does not list the recipe. */
  whenOnReview?: string[];
  /** The rule in one sentence. */
  what: string;
  /** Code whose appearance in a diff suggests the recipe applies; `[]` when none. */
  triggers: RecipeTrigger[];
  /** Code literal proving the recipe was followed; only with `triggers`. */
  check?: string;
  /** Lower snake case; `[]` when none. */
  tags: string[];
  /** The only kind of change the recipe governs; absent → either (`mode: all`, the default). */
  mode?: RecipeMode;
  /** Picomatch globs of the area, `**` when the file declares none. Never empty. */
  paths: string[];
}

/**
 * One `find_recipe` lookup the project had no sure rule for, kept on this
 * machine as a hint where a recipe may be missing (bd tea-rags-mcp-hyp8y.5).
 */
export interface RecipeMiss {
  intent: string;
  /** The file or directory named, from the root of the tree; absent when none inside the tree was. */
  relativePath?: string;
  /** The kind of change; absent when unknown. */
  mode?: RecipeMode;
  match: "none" | "possible";
  /** ISO date of the lookup. */
  recordedAt: string;
  /** relativePath of the first recipe listed; only with `possible`. */
  firstRecipe?: string;
}

/** Similarity thresholds of one recipes collection, taken from its own null distribution. */
export interface RecipeCalibration {
  /** Below it a recipe is not returned (spec T1). */
  possible: number;
  /** From it the best recipe is delivered as the answer, when it also leads by `margin` (spec T2). */
  confident: number;
  /** Lead over every other recipe of the collection that a confident one needs. */
  margin: number;
  /** Recipes the thresholds were computed over. */
  recipeCount: number;
}

/** One recipe's area and tags: the read path's tag line is built from these alone. */
export interface RecipeAreaTags {
  paths: string[];
  tags: string[];
}

/** What an index run of a recipes collection stores in its stats cache. */
export interface RecipeCollectionStats {
  /** Absent → too few recipes for a usable null distribution. */
  calibration?: RecipeCalibration;
  /**
   * Query-side vectors of each recipe's own `when` lines, base64 Float32, by
   * recipe relativePath. Present exactly when `calibration` is.
   */
  whenVectors?: Record<string, string[]>;
  areaTags: RecipeAreaTags[];
}
