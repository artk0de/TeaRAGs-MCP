/**
 * The `recipeTriggers` review section (bd tea-rags-mcp-hyp8y.1.10): the project
 * recipes the change may have to follow. A recipe is reported when its area
 * covers a changed file, its `mode` fits what the change does to that file, and
 * one of its `triggers` stands on a line the change added; a `check` literal
 * anywhere in the file proves it was followed.
 *
 * Recipe payloads come by scroll and the lines from the reviewed tree, so the
 * section needs neither an embedding nor the codegraph. A match is a hint for
 * the reader of the recipe, never a verdict.
 */

import {
  describeRecipeTrigger,
  recipeCoversPath,
  recipeFitsMode,
  recipeTriggerMatcher,
} from "../../../../domains/explore/index.js";
import type {
  RecipeTriggerRow,
  RecipeTriggersSectionPayload,
  ReviewSectionEnvelope,
  ReviewSectionNotJudgedEntry,
} from "../../../public/dto/review.js";
import type { IndexedRecipe } from "../../infra/payload-recipe-reader.js";
import { readMovedFileAddedRanges, type DiffScopeRead } from "../diff-scope-reader.js";
import type { ReviewRecipeCollection, ReviewSectionContext, ReviewSectionProvider } from "./review-section-provider.js";

const NO_RECIPE_COLLECTION = "the project has no collection of type recipes";
const NOT_INDEXED = "not indexed";
/** A changed file the tree holds and does not yield as text (oversized, unreadable). */
const FILE_TEXT_UNAVAILABLE = "fileTextUnavailable";

type RecipeTriggersAnswer = Partial<RecipeTriggersSectionPayload> & Partial<ReviewSectionEnvelope>;

export const recipeTriggersSectionProvider: ReviewSectionProvider = {
  id: "recipeTriggers",
  judgesWholeChange: true,

  isInDefaultSet: ({ recipeCollections = [] }) => recipeCollections.length > 0,

  isBuilt: ({ recipeCollections = [], readRecipes }) => {
    if (recipeCollections.length === 0) return { built: false, reason: NO_RECIPE_COLLECTION };
    if (readRecipes === undefined) return { built: false, reason: "recipe reader not wired" };
    if (recipeCollections.some(({ collectionName }) => collectionName !== undefined)) return { built: true };
    return { built: false, reason: recipeCollections.map(({ name }) => `${name}: ${NOT_INDEXED}`).join("; ") };
  },

  run: async (context): Promise<RecipeTriggersAnswer> => {
    const { recipeCollections = [], scope } = context;
    const { recipes, gaps } = await readTriggerRecipes(recipeCollections, context.readRecipes);
    if (gaps.length === recipeCollections.length) return { built: false, reason: gaps.join("; ") };

    const rows: RecipeTriggerRow[] = [];
    const notJudged: ReviewSectionNotJudgedEntry[] = [];
    for (const relPath of scope.files) {
      if (recipeCollections.some(({ admits }) => admits(relPath))) continue;
      const mode = scope.addedFiles?.has(relPath) ? "create" : "edit";
      const covering = recipes.filter(
        ({ recipe }) => recipeFitsMode(recipe, mode) && recipeCoversPath(recipe.paths, relPath),
      );
      if (covering.length === 0) continue;
      const text = context.readTreeFileText?.(relPath);
      if (text === undefined) {
        // A listed file the change deleted has nothing left to judge.
        if (context.treePathExists?.(relPath) ?? true) notJudged.push({ relPath, reason: FILE_TEXT_UNAVAILABLE });
        continue;
      }
      const addedLines = await readAddedLines(scope, relPath, text);
      rows.push(...covering.flatMap((covered) => triggerRowsOf(covered, relPath, text, addedLines)));
    }
    return {
      rows: rows.sort(byPlace),
      ...(notJudged.length > 0 ? { notJudged } : {}),
      ...(gaps.length > 0 ? { reason: `not built for ${gaps.join("; ")}` } : {}),
    };
  },
};

/** The recipes with triggers of every readable collection, one per recipe file, and why each other one gave none. */
async function readTriggerRecipes(
  recipeCollections: readonly ReviewRecipeCollection[],
  readRecipes: ReviewSectionContext["readRecipes"],
): Promise<{ recipes: IndexedRecipe[]; gaps: string[] }> {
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
  return { recipes: [...recipesByPath.values()].filter(({ recipe }) => recipe.triggers.length > 0), gaps };
}

/** The lines the change added, by number: the scope holds a moved file as added whole, so its ranges are read anew. */
async function readAddedLines(
  scope: DiffScopeRead,
  relPath: string,
  text: string,
): Promise<{ line: number; content: string }[]> {
  const movedFrom = scope.renamedFrom?.get(relPath);
  const ranges =
    movedFrom === undefined
      ? (scope.addedRanges.get(relPath) ?? [])
      : await readMovedFileAddedRanges(scope, movedFrom, relPath);
  return text
    .split("\n")
    .map((content, index) => ({ line: index + 1, content }))
    .filter(({ line }) => ranges.some(({ start, end }) => line >= start && line <= end));
}

/** One row per trigger of the recipe that an added line matches; none when the file carries the recipe's `check`. */
function triggerRowsOf(
  { relativePath: recipePath, recipe }: IndexedRecipe,
  relPath: string,
  text: string,
  addedLines: readonly { line: number; content: string }[],
): RecipeTriggerRow[] {
  const { check, what } = recipe;
  if (check !== undefined && text.includes(check)) return [];
  const triggersByName = new Map(recipe.triggers.map((trigger) => [describeRecipeTrigger(trigger), trigger]));
  return [...triggersByName].flatMap(([trigger, declared]) => {
    const matches = recipeTriggerMatcher(declared);
    const first = addedLines.find(({ content }) => matches(content));
    if (first === undefined) return [];
    const kind = check === undefined ? "unverifiable" : "unchecked";
    return [{ relativePath: relPath, line: first.line, trigger, kind, recipe: recipePath, what }];
  });
}

/** Path, then line; recipe and trigger only make the order total. */
function byPlace(a: RecipeTriggerRow, b: RecipeTriggerRow): number {
  return (
    a.relativePath.localeCompare(b.relativePath) ||
    a.line - b.line ||
    a.recipe.localeCompare(b.recipe) ||
    a.trigger.localeCompare(b.trigger)
  );
}
