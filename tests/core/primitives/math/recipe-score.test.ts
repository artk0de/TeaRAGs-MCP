import { describe, expect, it } from "vitest";

import { decodeVector, encodeVector, recipeScore } from "../../../../src/core/primitives/math/index.js";

describe("recipeScore", () => {
  it("is the mean of the document similarity and the best line similarity", () => {
    const lines = [
      [0, 1],
      [2, 0],
      [-1, 0],
    ];
    expect(recipeScore(0.5, [1, 0], lines)).toBe(0.75);
  });

  it("is the document similarity alone without lines", () => {
    expect(recipeScore(0.5, [1, 0], [])).toBe(0.5);
  });
});

describe("encodeVector / decodeVector", () => {
  it("round-trips a vector at Float32 precision, four bytes per value", () => {
    const vector = Array.from({ length: 768 }, (_, i) => Math.sin(i));
    const encoded = encodeVector(vector);
    expect(encoded).toHaveLength(4096);
    expect(decodeVector(encoded)).toEqual(vector.map(Math.fround));
  });
});
