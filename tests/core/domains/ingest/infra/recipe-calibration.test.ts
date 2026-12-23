import { beforeAll, describe, expect, it } from "vitest";

import { loadRecipeFixture, type RecipeFixture } from "../../../__helpers__/recipe-fixture.js";
import {
  computeRecipeCalibration,
  recipeNullScores,
} from "../../../../../src/core/domains/ingest/infra/recipe-calibration.js";
import { cosine, recipeScore } from "../../../../../src/core/primitives/math/index.js";

/** 0.00, 0.01 … 1.00: the quantile at p is p itself. */
const UNIFORM_SCORES = Array.from({ length: 101 }, (_, i) => i / 100);

describe("computeRecipeCalibration", () => {
  it("places the thresholds at the (1 - a)^(1/n) quantiles, a = 0.99 and a = 0.50", () => {
    const calibration = computeRecipeCalibration([UNIFORM_SCORES], 8);
    // 0.01^(1/8) = 0.562341, 0.5^(1/8) = 0.917004
    expect(calibration?.possible).toBeCloseTo(0.562341, 6);
    expect(calibration?.confident).toBeCloseTo(0.917004, 6);
    expect(calibration?.recipeCount).toBe(8);
  });

  it("interpolates between neighbouring scores of an unsorted distribution and leaves it unsorted", () => {
    const scores = [1, 0.1, 0, 0.4];
    const calibration = computeRecipeCalibration([scores], 8);
    // position 3 * 0.562341 = 1.687024 -> 0.1 + 0.687024 * 0.3
    expect(calibration?.possible).toBeCloseTo(0.306107, 6);
    // position 3 * 0.917004 = 2.751012 -> 0.4 + 0.751012 * 0.6
    expect(calibration?.confident).toBeCloseTo(0.850607, 6);
    expect(scores).toEqual([1, 0.1, 0, 0.4]);
  });

  it("raises both thresholds as an intent is compared with more recipes", () => {
    const small = computeRecipeCalibration([UNIFORM_SCORES], 8);
    const large = computeRecipeCalibration([UNIFORM_SCORES], 40);
    expect(large?.possible).toBeGreaterThan(small?.possible ?? Infinity);
    expect(large?.confident).toBeGreaterThan(small?.confident ?? Infinity);
  });

  it("is undefined for 7 recipes and defined for 8", () => {
    expect(computeRecipeCalibration([UNIFORM_SCORES], 7)).toBeUndefined();
    expect(computeRecipeCalibration([UNIFORM_SCORES], 8)).toBeDefined();
  });

  it("is undefined for an empty null distribution", () => {
    expect(computeRecipeCalibration([], 8)).toBeUndefined();
  });
});

describe("the margin of a confident answer", () => {
  it("is the 0.80 quantile of the gaps between the two best scores of a line, interpolated", () => {
    // Gaps 0, 0.1, 0.2, 0.4: position 3 * 0.8 = 2.4 -> 0.2 + 0.4 * 0.2
    const lines = [
      [0.5, 0.5, 0.1],
      [0.1, 0.6, 0.5],
      [0.7, 0.2, 0.5],
      [0.3, 0.1, 0.7],
    ];
    expect(computeRecipeCalibration(lines, 8)?.margin).toBeCloseTo(0.28, 12);
  });
});

describe("recipeNullScores", () => {
  it("takes the best of the other recipe's own lines, and groups the scores by line", () => {
    const scores = recipeNullScores(
      [
        { recipeIndex: 0, vector: [1, 0] },
        { recipeIndex: 1, vector: [0, 1] },
        { recipeIndex: 1, vector: [1, 0] },
      ],
      [
        [1, 0],
        [0, 1],
      ],
    );
    expect(scores).toEqual([[0.5], [0], [1]]);
  });

  it("scores each when line against every recipe but its own", () => {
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
    ).flat();
    // Line of recipe 0: against 1 (no lines, so its document alone) and against 2,
    // half its document (0.6) and half its line (0). Line of recipe 2: against 0 and 1.
    expect(scores).toHaveLength(4);
    [0, 0.3, 0, 1].forEach((expected, i) => {
      expect(scores[i]).toBeCloseTo(expected, 12);
    });
  });

  it("is empty when the only recipe is the line's own", () => {
    expect(recipeNullScores([{ recipeIndex: 0, vector: [1, 0] }], [[1, 0]]).flat()).toEqual([]);
  });
});

describe("recipe calibration on the measured fixture", () => {
  interface TopAnswer {
    score: number;
    /** Distance to the second best recipe. */
    lead: number;
    expected: string | null;
    actual: string;
  }

  let fixture: RecipeFixture;
  let nullScores: number[][];
  let calibration: NonNullable<ReturnType<typeof computeRecipeCalibration>>;
  let answers: TopAnswer[];

  beforeAll(() => {
    fixture = loadRecipeFixture();
    nullScores = recipeNullScores(fixture.whenVectors, fixture.recipeVectors);
    const computed = computeRecipeCalibration(nullScores, fixture.recipes.length);
    if (!computed) throw new Error("the fixture must calibrate");
    calibration = computed;
    answers = fixture.intentVectors.map((intentVector, i) => {
      const scores = fixture.recipeVectors.map((recipeVector, recipe) =>
        recipeScore(
          cosine(intentVector, recipeVector),
          intentVector,
          fixture.whenVectors.filter(({ recipeIndex }) => recipeIndex === recipe).map(({ vector }) => vector),
        ),
      );
      const [score, second] = [...scores].sort((a, b) => b - a);
      return {
        score,
        lead: score - second,
        expected: fixture.intents[i].expectedRecipeId,
        actual: fixture.recipes[scores.indexOf(score)].id,
      };
    });
  });

  it("holds 40 recipes, 100 matched and 20 no-match intents, 3120 null scores", () => {
    expect(fixture.recipes).toHaveLength(40);
    expect(answers.filter((a) => a.expected !== null)).toHaveLength(100);
    expect(answers.filter((a) => a.expected === null)).toHaveLength(20);
    expect(nullScores.flat()).toHaveLength(3120);
  });

  it("reproduces the measured thresholds", () => {
    expect(calibration.possible).toBeCloseTo(0.7701, 3);
    expect(calibration.confident).toBeCloseTo(0.8094, 3);
    expect(calibration.margin).toBeCloseTo(0.0333, 3);
    expect(calibration.recipeCount).toBe(40);
  });

  it("ranks the right recipe first for 79 of 100 matched intents, one of them below possible", () => {
    const first = answers.filter((a) => a.actual === a.expected);
    expect(first).toHaveLength(79);
    expect(first.filter((a) => a.score < calibration.possible)).toHaveLength(1);
  });

  it("answers at least 68 of 100 matched intents right at top-1 and at or above possible", () => {
    const right = answers.filter((a) => a.actual === a.expected && a.score >= calibration.possible);
    expect(right.length).toBeGreaterThanOrEqual(68);
  });

  it("gives no no-match intent a confident answer", () => {
    expect(answers.filter((a) => a.expected === null && a.score >= calibration.confident)).toEqual([]);
  });

  it("delivers right recipes as confident and at most one wrong one", () => {
    const confident = answers.filter(
      (a) => a.expected !== null && a.score >= calibration.confident && a.lead >= calibration.margin,
    );
    expect(confident.filter((a) => a.actual !== a.expected).length).toBeLessThanOrEqual(1);
    expect(confident.length).toBeGreaterThan(0);
  });
});
