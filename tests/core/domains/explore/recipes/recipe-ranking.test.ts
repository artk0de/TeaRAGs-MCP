import { describe, expect, it } from "vitest";

import { loadRecipeFixture } from "../../../__helpers__/recipe-fixture.js";
import type { RecipeCalibration } from "../../../../../src/core/contracts/types/recipe.js";
import {
  mergeZonedRecipes,
  recipeBodyOf,
  scoreRecipes,
  zoneRecipes,
  type RecipeCandidate,
} from "../../../../../src/core/domains/explore/recipes/index.js";
import {
  computeRecipeCalibration,
  recipeNullScores,
} from "../../../../../src/core/domains/ingest/infra/recipe-calibration.js";
import { cosine, encodeVector } from "../../../../../src/core/primitives/math/index.js";

const CALIBRATION: RecipeCalibration = { possible: 0.6, confident: 0.8, margin: 0, recipeCount: 10 };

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

  it("keeps the rest behind, on the same scale, when asked to", () => {
    const zoned = zoneRecipes([candidate("a", 0.7), candidate("b", 0.5), candidate("c", 0.4)], CALIBRATION, {
      keepRest: true,
    });

    expect(zoned.map(({ relativePath, zone }) => `${relativePath}:${zone}`)).toEqual([
      "a:possible",
      "b:rest",
      "c:rest",
    ]);
    expect(mergeZonedRecipes([[...zoned].reverse()]).map(({ relativePath }) => relativePath)).toEqual(["a", "b", "c"]);
  });

  it("answers possible at best without a calibration, whatever the score", () => {
    expect(zonesOf([candidate("a", 0.99), candidate("b", 0.1)])).toEqual(["a:possible", "b:possible"]);
  });
});

describe("zoneRecipes — the lead a confident recipe needs", () => {
  const WITH_MARGIN: RecipeCalibration = { ...CALIBRATION, margin: 0.0625 };

  it("keeps the best recipe possible while a rival is closer than the margin", () => {
    expect(zonesOf([candidate("a", 0.875), candidate("b", 0.75)], WITH_MARGIN)).toEqual(["a:confident", "b:possible"]);
    expect(zonesOf([candidate("a", 0.875), candidate("b", 0.8125)], WITH_MARGIN)).toEqual([
      "a:confident",
      "b:possible",
    ]);
    expect(zonesOf([candidate("a", 0.875), candidate("b", 0.85)], WITH_MARGIN)).toEqual(["a:possible", "b:possible"]);
  });

  it("makes at most one recipe confident, none on a tie, and a lone one on its score", () => {
    expect(zonesOf([candidate("a", 0.9), candidate("b", 0.95)], CALIBRATION)).toEqual(["a:possible", "b:confident"]);
    expect(zonesOf([candidate("a", 0.9), candidate("b", 0.9)], CALIBRATION)).toEqual(["a:possible", "b:possible"]);
    expect(zonesOf([candidate("a", 0.9)], WITH_MARGIN)).toEqual(["a:confident"]);
  });

  it("never makes a recipe scored by its document alone confident, and still counts it as a rival", () => {
    const unlined = { ...candidate("new", 0.9), documentOnly: true };
    expect(zonesOf([unlined], WITH_MARGIN)).toEqual(["new:possible"]);
    expect(zonesOf([unlined, candidate("a", 0.89)], WITH_MARGIN)).toEqual(["new:possible", "a:possible"]);
  });
});

describe("scoreRecipes", () => {
  const stats = {
    areaTags: [],
    calibration: CALIBRATION,
    whenVectors: { a: [encodeVector([0, 1]), encodeVector([1, 0])], b: [encodeVector([0, 1])] },
  };
  const scored = [candidate("a", 0.5), candidate("b", 0.5), candidate("new", 0.5)];

  it("averages the document similarity with the best of the recipe's own lines", () => {
    const { recipes, calibration } = scoreRecipes(scored, [1, 0], stats);
    expect(recipes.map(({ score }) => score)).toEqual([0.75, 0.25, 0.5]);
    expect(calibration).toEqual(CALIBRATION);
  });

  it("marks a recipe without stored lines, which keeps its document similarity", () => {
    const { recipes } = scoreRecipes(scored, [1, 0], stats);
    expect(recipes.map(({ documentOnly }) => documentOnly ?? false)).toEqual([false, false, true]);
  });

  it.each([
    ["no stats", undefined],
    ["no calibration", { areaTags: [] }],
    ["no vectors", { areaTags: [], calibration: CALIBRATION }],
    [
      "a calibration without margin",
      { ...stats, calibration: { possible: 0.6, confident: 0.8, recipeCount: 10 } as RecipeCalibration },
    ],
  ])("reads %s as uncalibrated and keeps the document similarity", (_, persisted) => {
    const { recipes, calibration } = scoreRecipes(scored, [1, 0], persisted);
    expect(calibration).toBeUndefined();
    expect(recipes.map(({ score }) => score)).toEqual([0.5, 0.5, 0.5]);
  });
});

describe("mergeZonedRecipes", () => {
  const order = (...lists: ReturnType<typeof zoneRecipes>[]) =>
    mergeZonedRecipes(lists).map(({ relativePath }) => relativePath);

  it("orders by zone, then by position between the collection's own thresholds, never by raw score", () => {
    const low: RecipeCalibration = { possible: 0.2, confident: 0.4, margin: 0, recipeCount: 10 };
    const high = zoneRecipes([candidate("high-possible", 0.65)], CALIBRATION);
    const own = zoneRecipes([candidate("low-possible", 0.35), candidate("low-confident", 0.41)], low);
    expect(order(high, own)).toEqual(["low-confident", "low-possible", "high-possible"]);
  });

  it("at an equal position and area puts a recipe that names its mode before one for either kind", () => {
    const named = candidate("named", 0.7);
    const zoned = zoneRecipes(
      [candidate("either", 0.7), { ...named, recipe: { ...named.recipe, mode: "edit" as const } }],
      CALIBRATION,
    );
    expect(order(zoned)).toEqual(["named", "either"]);
  });

  it("puts a recipe demoted by the margin behind another collection's confident one, first within its own", () => {
    const demoted = zoneRecipes([candidate("second", 0.98), candidate("demoted", 0.99), candidate("third", 0.7)], {
      ...CALIBRATION,
      margin: 0.1,
    });
    const confident = zoneRecipes([candidate("confident", 0.81)], CALIBRATION);
    expect(order(demoted, confident)).toEqual(["confident", "demoted", "second", "third"]);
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
  it("keeps the pinned targets: 78 right top-1 answers, 21 confident right and 1 wrong, none for a no-match intent", () => {
    const { recipes, intents, intentVectors, recipeVectors, whenVectors } = loadRecipeFixture();
    const calibration = computeRecipeCalibration(recipeNullScores(whenVectors, recipeVectors), recipes.length);
    const whenVectorsById: Record<string, string[]> = {};
    for (const { recipeIndex, vector } of whenVectors) {
      (whenVectorsById[recipes[recipeIndex].id] ??= []).push(encodeVector(vector));
    }
    const stats = { areaTags: [], calibration, whenVectors: whenVectorsById };
    const answers = intents.map(({ expectedRecipeId }, row) => {
      const byDocument = recipes.map(({ id }, i) => candidate(id, cosine(intentVectors[row], recipeVectors[i])));
      const scored = scoreRecipes(byDocument, intentVectors[row], stats);
      return { expectedRecipeId, top: mergeZonedRecipes([zoneRecipes(scored.recipes, scored.calibration)]).at(0) };
    });
    const matched = answers.filter(({ expectedRecipeId }) => expectedRecipeId !== null);
    const unmatched = answers.filter(({ expectedRecipeId }) => expectedRecipeId === null);

    expect(matched).toHaveLength(100);
    expect(unmatched).toHaveLength(20);
    expect(matched.filter(({ expectedRecipeId, top }) => top?.relativePath === expectedRecipeId).length).toBe(78);
    expect(unmatched.filter(({ top }) => top?.zone === "confident")).toEqual([]);
    const confident = matched.filter(({ top }) => top?.zone === "confident");
    const right = confident.filter(({ expectedRecipeId, top }) => top?.relativePath === expectedRecipeId);
    expect({ right: right.length, wrong: confident.length - right.length }).toEqual({ right: 21, wrong: 1 });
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
