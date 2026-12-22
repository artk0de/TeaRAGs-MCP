import { describe, expect, it, vi } from "vitest";

import { readPayloadRecipes } from "../../../../../src/core/api/internal/infra/payload-recipe-reader.js";

const RECIPE = { when: ["w"], what: "rule", triggers: ["fetch("], tags: [], strength: "must", paths: ["**"] };

describe("readPayloadRecipes", () => {
  it("returns the recipe of every page and skips points that hold none", async () => {
    const scrollPayloadPages = vi.fn(async function* () {
      yield [
        { id: 1, payload: { relativePath: "recipes/a.md", recipe: RECIPE } },
        { id: 2, payload: { relativePath: "recipes/no-recipe.md" } },
      ];
      yield [
        { id: 3, payload: { recipe: RECIPE } },
        { id: 4, payload: { relativePath: "recipes/b.md", recipe: RECIPE } },
      ];
    });

    const recipes = await readPayloadRecipes({ scrollPayloadPages }, "code_recipes");

    expect(recipes).toEqual([
      { relativePath: "recipes/a.md", recipe: RECIPE },
      { relativePath: "recipes/b.md", recipe: RECIPE },
    ]);
    expect(scrollPayloadPages).toHaveBeenCalledWith("code_recipes", ["relativePath", "recipe"]);
  });
});
