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
import { readReviewRecipes, recipeSectionContract } from "./review-recipes-read.js";
import type { ReviewSectionProvider } from "./review-section-provider.js";

/** A changed file the tree holds and does not yield as text (oversized, unreadable). */
const FILE_TEXT_UNAVAILABLE = "fileTextUnavailable";

type RecipeTriggersAnswer = Partial<RecipeTriggersSectionPayload> & Partial<ReviewSectionEnvelope>;

export const recipeTriggersSectionProvider: ReviewSectionProvider = {
  id: "recipeTriggers",
  ...recipeSectionContract,

  run: async (context): Promise<RecipeTriggersAnswer> => {
    const { recipeCollections = [], scope } = context;
    const { recipes: indexed, envelope } = await readReviewRecipes(context);
    if (envelope.built === false) return envelope;
    const recipes = indexed.filter(({ recipe }) => recipe.triggers.length > 0);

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
      ...envelope,
    };
  },
};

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
