import { beforeAll, describe, expect, it } from "vitest";

import { loadRecipeFixture, type RecipeFixture } from "../../../__helpers__/recipe-fixture.js";
import {
  computeRecipeCalibration,
  recipeNullScores,
} from "../../../../../src/core/domains/ingest/infra/recipe-calibration.js";
import { cosine } from "../../../../../src/core/primitives/math/index.js";

/** 0.00, 0.01 … 1.00: the quantile at p is p itself. */
const UNIFORM_SCORES = Array.from({ length: 101 }, (_, i) => i / 100);

describe("computeRecipeCalibration", () => {
  it("places the thresholds at the (1 - a)^(1/n) quantiles, a = 0.99 and a = 0.25", () => {
    const calibration = computeRecipeCalibration(UNIFORM_SCORES, 8);
    // 0.01^(1/8) = 0.562341, 0.75^(1/8) = 0.964679
    expect(calibration?.possible).toBeCloseTo(0.562341, 6);
    expect(calibration?.confident).toBeCloseTo(0.964679, 6);
    expect(calibration?.recipeCount).toBe(8);
  });

  it("interpolates between neighbouring scores of an unsorted distribution and leaves it unsorted", () => {
    const scores = [1, 0.1, 0, 0.4];
    const calibration = computeRecipeCalibration(scores, 8);
    // position 3 * 0.562341 = 1.687024 -> 0.1 + 0.687024 * 0.3
    expect(calibration?.possible).toBeCloseTo(0.306107, 6);
    // position 3 * 0.964679 = 2.894036 -> 0.4 + 0.894036 * 0.6
    expect(calibration?.confident).toBeCloseTo(0.936422, 6);
    expect(scores).toEqual([1, 0.1, 0, 0.4]);
  });

  it("raises both thresholds as an intent is compared with more recipes", () => {
    const small = computeRecipeCalibration(UNIFORM_SCORES, 8);
    const large = computeRecipeCalibration(UNIFORM_SCORES, 40);
    expect(large?.possible).toBeGreaterThan(small?.possible ?? Infinity);
    expect(large?.confident).toBeGreaterThan(small?.confident ?? Infinity);
  });

  it("is undefined for 7 recipes and defined for 8", () => {
    expect(computeRecipeCalibration(UNIFORM_SCORES, 7)).toBeUndefined();
    expect(computeRecipeCalibration(UNIFORM_SCORES, 8)).toBeDefined();
  });

  it("is undefined for an empty null distribution", () => {
    expect(computeRecipeCalibration([], 8)).toBeUndefined();
  });
});

describe("recipeNullScores", () => {
  it("scores each when line by cosine against every recipe but its own", () => {
    const recipeVectors = [
      [1, 0],
      [0, 2],
      [3, 4],
    ];
    const scores = recipeNullScores(
      [
        { recipeIndex: 0, vector: [5, 0] },
        { recipeIndex: 2, vector: [0, 1] },
      ],
      recipeVectors,
    );
    // Line of recipe 0: against 1 and 2. Line of recipe 2: against 0 and 1.
    expect(scores).toHaveLength(4);
    [0, 0.6, 0, 1].forEach((expected, i) => {
      expect(scores[i]).toBeCloseTo(expected, 12);
    });
  });

  it("is empty when the only recipe is the line's own", () => {
    expect(recipeNullScores([{ recipeIndex: 0, vector: [1, 0] }], [[1, 0]])).toEqual([]);
  });
});

describe("recipe calibration on the measured fixture", () => {
  interface TopAnswer {
    score: number;
    expected: string | null;
    actual: string;
  }

  let fixture: RecipeFixture;
  let nullScores: number[];
  let calibration: NonNullable<ReturnType<typeof computeRecipeCalibration>>;
  let answers: TopAnswer[];

  beforeAll(() => {
    fixture = loadRecipeFixture();
    nullScores = recipeNullScores(fixture.whenVectors, fixture.recipeVectors);
    const computed = computeRecipeCalibration(nullScores, fixture.recipes.length);
    if (!computed) throw new Error("the fixture must calibrate");
    calibration = computed;
    answers = fixture.intentVectors.map((intentVector, i) => {
      const scores = fixture.recipeVectors.map((recipeVector) => cosine(intentVector, recipeVector));
      const score = Math.max(...scores);
      return {
        score,
        expected: fixture.intents[i].expectedRecipeId,
        actual: fixture.recipes[scores.indexOf(score)].id,
      };
    });
  });

  it("holds 40 recipes, 100 matched and 20 no-match intents, 3120 null scores", () => {
    expect(fixture.recipes).toHaveLength(40);
    expect(answers.filter((a) => a.expected !== null)).toHaveLength(100);
    expect(answers.filter((a) => a.expected === null)).toHaveLength(20);
    expect(nullScores).toHaveLength(3120);
  });

  it("reproduces the measured thresholds", () => {
    expect(calibration.possible).toBeCloseTo(0.7677, 3);
    expect(calibration.confident).toBeCloseTo(0.8248, 3);
    expect(calibration.recipeCount).toBe(40);
  });

  it("answers at least 68 of 100 matched intents right at top-1 and at or above possible", () => {
    const right = answers.filter((a) => a.actual === a.expected && a.score >= calibration.possible);
    expect(right.length).toBeGreaterThanOrEqual(68);
  });

  it("gives no no-match intent a confident answer", () => {
    expect(answers.filter((a) => a.expected === null && a.score >= calibration.confident)).toEqual([]);
  });

  it("delivers right recipes as confident and never a wrong one", () => {
    const confident = answers.filter((a) => a.expected !== null && a.score >= calibration.confident);
    expect(confident.filter((a) => a.actual !== a.expected)).toEqual([]);
    expect(confident.length).toBeGreaterThan(0);
  });
});
