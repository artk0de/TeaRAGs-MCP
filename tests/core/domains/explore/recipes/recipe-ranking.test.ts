import { describe, expect, it } from "vitest";

import { loadRecipeFixture } from "../../../__helpers__/recipe-fixture.js";
import type { RecipeCalibration } from "../../../../../src/core/contracts/types/recipe.js";
import {
  mergeZonedRecipes,
  recipeBodyOf,
  zoneRecipes,
  type RecipeCandidate,
} from "../../../../../src/core/domains/explore/recipes/index.js";
import {
  computeRecipeCalibration,
  recipeNullScores,
} from "../../../../../src/core/domains/ingest/infra/recipe-calibration.js";
import { cosine } from "../../../../../src/core/primitives/math/index.js";

const CALIBRATION: RecipeCalibration = { possible: 0.6, confident: 0.8, recipeCount: 10 };

function candidate(relativePath: string, score: number, paths = ["**"], collection = "recipes"): RecipeCandidate {
  return {
    collection,
    relativePath,
    score,
    recipe: { when: ["w"], what: relativePath, triggers: [], tags: [], strength: "should", paths },
  };
}

const zonesOf = (candidates: RecipeCandidate[], calibration?: RecipeCalibration) =>
  zoneRecipes(candidates, calibration).map(({ relativePath, zone }) => `${relativePath}:${zone}`);

describe("zoneRecipes", () => {
  it("splits the scale at the thresholds, both inclusive, and drops what is below", () => {
    const scored = [candidate("a", 0.8), candidate("b", 0.79), candidate("c", 0.6), candidate("d", 0.59)];
    expect(zonesOf(scored, CALIBRATION)).toEqual(["a:confident", "b:possible", "c:possible"]);
  });

  it("answers possible at best without a calibration, whatever the score", () => {
    expect(zonesOf([candidate("a", 0.99), candidate("b", 0.1)])).toEqual(["a:possible", "b:possible"]);
  });
});

describe("mergeZonedRecipes", () => {
  const order = (...lists: ReturnType<typeof zoneRecipes>[]) =>
    mergeZonedRecipes(lists).map(({ relativePath }) => relativePath);

  it("orders by zone, then by position between the collection's own thresholds, never by raw score", () => {
    const low: RecipeCalibration = { possible: 0.2, confident: 0.4, recipeCount: 10 };
    const high = zoneRecipes([candidate("high-possible", 0.65)], CALIBRATION);
    const own = zoneRecipes([candidate("low-possible", 0.35), candidate("low-confident", 0.41)], low);
    expect(order(high, own)).toEqual(["low-confident", "low-possible", "high-possible"]);
  });

  it("puts the narrower area first at an equal position, then keeps the given order", () => {
    const rows = zoneRecipes(
      [candidate("wide", 0.7), candidate("narrow", 0.7, ["src/core/**"]), candidate("wide-too", 0.7)],
      CALIBRATION,
    );
    expect(order(rows)).toEqual(["narrow", "wide", "wide-too"]);
  });

  it("ranks an uncalibrated collection by its own scores, behind calibrated candidates", () => {
    const uncalibrated = zoneRecipes([candidate("u2", 0.9, ["src/core/**"]), candidate("u1", 0.95)], undefined);
    const calibrated = zoneRecipes([candidate("c", 0.61)], CALIBRATION);
    expect(order(uncalibrated, calibrated)).toEqual(["c", "u1", "u2"]);
  });
});

describe("the measured fixture through the zones", () => {
  it("keeps the pinned targets: 68 right top-1 answers, no confident answer for a no-match intent", () => {
    const { recipes, intents, intentVectors, recipeVectors, whenVectors } = loadRecipeFixture();
    const calibration = computeRecipeCalibration(recipeNullScores(whenVectors, recipeVectors), recipes.length);
    const answers = intents.map(({ expectedRecipeId }, row) => {
      const scored = recipes.map(({ id }, i) => candidate(id, cosine(intentVectors[row], recipeVectors[i])));
      return { expectedRecipeId, top: mergeZonedRecipes([zoneRecipes(scored, calibration)]).at(0) };
    });
    const matched = answers.filter(({ expectedRecipeId }) => expectedRecipeId !== null);
    const unmatched = answers.filter(({ expectedRecipeId }) => expectedRecipeId === null);

    expect(matched).toHaveLength(100);
    expect(unmatched).toHaveLength(20);
    expect(
      matched.filter(({ expectedRecipeId, top }) => top?.relativePath === expectedRecipeId).length,
    ).toBeGreaterThanOrEqual(68);
    expect(unmatched.filter(({ top }) => top?.zone === "confident")).toEqual([]);
    expect(
      matched.filter(({ expectedRecipeId, top }) => top?.zone === "confident" && top.relativePath !== expectedRecipeId),
    ).toEqual([]);
  });
});

describe("recipeBodyOf", () => {
  it("returns the content after the frontmatter", () => {
    expect(recipeBodyOf("---\nwhat: x\n---\n\n# Title\n\n---\ntext\n")).toBe("# Title\n\n---\ntext");
    expect(recipeBodyOf("---\r\nwhat: x\r\n---\r\n# Title\r\n")).toBe("# Title");
  });

  it("returns a file without frontmatter whole", () => {
    expect(recipeBodyOf("# Title\n")).toBe("# Title");
  });
});
