/** The recipes a reviewer must check, picked for the changed files (epic bd tea-rags-mcp-hyp8y). */
import { describe, expect, it } from "vitest";

import type { RecipePayload } from "../../../../../src/core/contracts/types/recipe.js";
import { selectRecipesForReview } from "../../../../../src/core/domains/explore/recipes/recipe-review.js";

const CLIENT = "src/adapters/client.ts";
const GUIDE = "docs/guide.md";

function indexed(relativePath: string, overrides: Partial<RecipePayload> = {}) {
  const recipe: RecipePayload = {
    when: [],
    whenOnReview: ["the diff adds a remote call"],
    what: `rule of ${relativePath}`,
    triggers: [],
    tags: [],
    paths: ["**"],
    ...overrides,
  };
  return { relativePath, recipe };
}

/** The recipe without a condition for a reviewer: the key is absent, as ingest writes it. */
function withoutCondition(relativePath: string, overrides: Partial<RecipePayload> = {}) {
  const { relativePath: path, recipe } = indexed(relativePath, { when: ["call a service"], ...overrides });
  const { whenOnReview: _absent, ...rest } = recipe;
  return { relativePath: path, recipe: rest };
}

const listed = (...args: Parameters<typeof selectRecipesForReview>) =>
  selectRecipesForReview(...args).selected.map(({ recipe, files }) => [recipe.relativePath, files]);

describe("selectRecipesForReview", () => {
  it("lists the narrowest area first, then by path", () => {
    const recipes = [
      indexed("r/project.md"),
      indexed("r/z.md", { paths: ["src/adapters/**"] }),
      indexed("r/a.md", { paths: ["src/adapters/**"] }),
      indexed("r/src.md", { paths: ["src/**"] }),
    ];
    expect(listed(recipes, [{ relativePath: CLIENT }]).map(([path]) => path)).toEqual([
      "r/a.md",
      "r/z.md",
      "r/src.md",
      "r/project.md",
    ]);
  });

  it("gives one row per recipe with the files it covers, and none to a recipe that covers no file", () => {
    const recipes = [
      indexed("r/all.md"),
      indexed("r/src.md", { paths: ["src/**"] }),
      indexed("r/web.md", { paths: ["web/**"] }),
    ];
    expect(listed(recipes, [{ relativePath: GUIDE }, { relativePath: CLIENT }])).toEqual([
      ["r/src.md", [CLIENT]],
      ["r/all.md", [GUIDE, CLIENT]],
    ]);
  });

  it("skips a create recipe for an edited file and keeps it for a file whose change is unknown", () => {
    const recipes = [indexed("r/new.md", { mode: "create" })];
    expect(listed(recipes, [{ relativePath: CLIENT, mode: "edit" }])).toEqual([]);
    expect(listed(recipes, [{ relativePath: CLIENT, mode: "create" }])).toEqual([["r/new.md", [CLIENT]]]);
    expect(listed(recipes, [{ relativePath: CLIENT }])).toEqual([["r/new.md", [CLIENT]]]);
  });

  it("counts the recipes without a condition that cover the change, and those alone", () => {
    const recipes = [
      indexed("r/listed.md"),
      withoutCondition("r/covers.md"),
      withoutCondition("r/elsewhere.md", { paths: ["web/**"] }),
      withoutCondition("r/new.md", { mode: "create" }),
    ];
    const files = [
      { relativePath: CLIENT, mode: "edit" as const },
      { relativePath: GUIDE, mode: "edit" as const },
    ];
    expect(selectRecipesForReview(recipes, files).withoutReviewCondition).toBe(1);
  });

  it("answers nothing for no files", () => {
    expect(selectRecipesForReview([indexed("r/a.md"), withoutCondition("r/b.md")], [])).toEqual({
      selected: [],
      withoutReviewCondition: 0,
    });
  });
});
