/**
 * The `recipeReview` review section (epic bd tea-rags-mcp-hyp8y): the recipes a
 * reviewer must check for the changed files, by area and kind of change alone.
 */
import { describe, expect, it, vi } from "vitest";

import type { DiffScopeRead } from "../../../../../../src/core/api/internal/ops/diff-scope-reader.js";
import {
  recipeReviewSectionProvider,
  recipeTriggersSectionProvider,
  REVIEW_SECTION_PROVIDERS,
  reviewSectionIds,
  type IndexedRecipe,
  type ReviewRecipeCollection,
  type ReviewSectionContext,
} from "../../../../../../src/core/api/internal/ops/review-sections/index.js";
import type { RecipeReviewSectionResult } from "../../../../../../src/core/api/public/dto/review.js";
import type { RecipePayload } from "../../../../../../src/core/contracts/types/recipe.js";

const CLIENT = "src/client.ts";
const SERVER = "src/server.ts";
const RULE = "docs/recipes/rule.md";
const CONDITION = ["the diff adds a remote call"];

function recipe(relativePath: string, overrides: Partial<RecipePayload> = {}): IndexedRecipe {
  return {
    relativePath,
    recipe: {
      when: [],
      whenOnReview: CONDITION,
      what: `rule of ${relativePath}`,
      triggers: [],
      tags: [],
      paths: ["src/**"],
      ...overrides,
    },
  };
}

const withoutCondition = (relativePath: string): IndexedRecipe => {
  const { recipe: payload } = recipe(relativePath, { when: ["call a service"] });
  const { whenOnReview: _absent, ...rest } = payload;
  return { relativePath, recipe: rest };
};

const collection = (name: string, overrides: Partial<ReviewRecipeCollection> = {}): ReviewRecipeCollection => ({
  name,
  collectionName: `code_${name}`,
  admits: (relPath) => /(^|\/)recipes\/.*\.md$/.test(relPath),
  ...overrides,
});

interface Change {
  files: string[];
  added?: string[];
  /** Paths of `files` the change deleted. */
  deleted?: string[];
  recipes?: Record<string, IndexedRecipe[]>;
  collections?: ReviewRecipeCollection[];
}

function contextOf({ files, added = [], deleted = [], recipes = {}, collections }: Change): ReviewSectionContext {
  return {
    scope: { files, addedRanges: new Map(), addedFiles: new Set(added) } as unknown as DiffScopeRead,
    treePathExists: (relPath: string) => !deleted.includes(relPath),
    recipeCollections: collections ?? Object.keys(recipes).map((name) => collection(name)),
    readRecipes: vi.fn(async (collectionName: string) => {
      const read = recipes[collectionName.replace("code_", "")];
      if (read === undefined) throw new Error("backend down");
      return read;
    }),
  } as unknown as ReviewSectionContext;
}

const run = async (change: Change) =>
  (await recipeReviewSectionProvider.run(contextOf(change))) as RecipeReviewSectionResult;

describe("recipeReview — port contract", () => {
  it("is registered, judges the change as one, and is in the default set only with a recipes collection", () => {
    expect(REVIEW_SECTION_PROVIDERS).toContain(recipeReviewSectionProvider);
    expect(reviewSectionIds).toContain("recipeReview");
    expect(recipeReviewSectionProvider.judgesWholeChange).toBe(true);
    expect(recipeReviewSectionProvider.isInDefaultSet?.({})).toBe(false);
    expect(recipeReviewSectionProvider.isInDefaultSet?.({ recipeCollections: [collection("recipes")] })).toBe(true);
  });

  it.each([
    ["no recipes collection", []],
    ["one never indexed", [collection("rules", { collectionName: undefined })]],
    ["one that can be read", [collection("rules")]],
  ])("is built or not, with the reason, exactly as recipeTriggers: %s", (_case, collections) => {
    const context = contextOf({ files: [], collections });
    expect(recipeReviewSectionProvider.isBuilt(context)).toEqual(recipeTriggersSectionProvider.isBuilt(context));
  });
});

describe("recipeReview — rows", () => {
  it("one row per recipe over the files it covers, with its conditions, and the count of recipes without one", async () => {
    const recipes = [
      recipe("a.md"),
      recipe("narrow.md", { paths: ["src/server.ts"] }),
      recipe("web.md", { paths: ["web/**"] }),
      withoutCondition("plain.md"),
    ];
    expect(await run({ files: [CLIENT, SERVER], recipes: { recipes } })).toEqual({
      rows: [
        { recipe: "narrow.md", whenOnReview: CONDITION, fileCount: 1, files: [SERVER] },
        { recipe: "a.md", whenOnReview: CONDITION, fileCount: 2, files: [CLIENT, SERVER] },
      ],
      total: 2,
      withoutReviewCondition: 1,
    });
  });

  it("an added file counts as create, any other as edit", async () => {
    const recipes = { recipes: [recipe("create.md", { mode: "create" }), recipe("edit.md", { mode: "edit" })] };
    const { rows } = await run({ files: [CLIENT, SERVER], added: [CLIENT], recipes });
    expect(rows.map((row) => [row.recipe, row.files])).toEqual([
      ["create.md", [CLIENT]],
      ["edit.md", [SERVER]],
    ]);
  });

  it("skips a deleted file and a recipe file itself", async () => {
    const recipes = { recipes: [recipe("all.md", { paths: ["**"] }), withoutCondition("plain.md")] };
    expect(await run({ files: [CLIENT, RULE], deleted: [CLIENT], recipes })).toEqual({
      rows: [],
      total: 0,
      withoutReviewCondition: 0,
    });
  });

  it("counts the files of a wide recipe instead of naming them", async () => {
    const files = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"];
    const recipes = { recipes: [recipe("wide.md"), recipe("narrow.md", { paths: ["src/{a,b,c}.ts"] })] };
    expect((await run({ files, recipes })).rows).toEqual([
      { recipe: "narrow.md", whenOnReview: CONDITION, fileCount: 3, files: files.slice(0, 3) },
      { recipe: "wide.md", whenOnReview: CONDITION, fileCount: 4 },
    ]);
  });
});

describe("recipeReview — several collections", () => {
  it("lists a recipe two of them index once, and names the one that gave none", async () => {
    const result = await run({
      files: [CLIENT],
      recipes: { one: [recipe("a.md")], two: [recipe("a.md")] },
      collections: [collection("one"), collection("two"), collection("new", { collectionName: undefined })],
    });
    expect(result.rows.map((row) => row.recipe)).toEqual(["a.md"]);
    expect(result.reason).toBe("not built for new: not indexed");
  });

  it("is not built when no collection can be read", async () => {
    expect(await run({ files: [CLIENT], collections: [collection("one")] })).toEqual({
      built: false,
      reason: "one: backend down",
    });
  });
});
