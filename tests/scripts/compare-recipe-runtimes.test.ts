/**
 * The GGUF-against-ONNX agreement check the owner runs before the llama-server
 * path becomes the recipes default (bd tea-rags-mcp-hyp8y.1.14). Synthetic
 * vectors only: no embedding runtime, no server.
 */
import { describe, expect, it } from "vitest";

import {
  compareRecipeRuntimes,
  embedRecipeRuntime,
  parseCompareArguments,
  readOnnxVectors,
  readRecipeIntentSet,
  renderRecipeRuntimeComparison,
  type RecipeIntentSet,
  type RecipeRuntimeVectors,
} from "../../scripts/compare-recipe-runtimes.js";
import { loadRecipeFixture } from "../core/__helpers__/recipe-fixture.js";

const RECIPES = 10;
const INTENTS_PER_RECIPE = 8;
const NO_MATCH_INTENTS = 5;
const SPARE = RECIPES;
const DIMENSIONS = RECIPES + 2;

function vector(weights: Record<number, number>, base = 0): number[] {
  return Array.from({ length: DIMENSIONS }, (_, i) => (weights[i] ?? 0) + (i < RECIPES ? base : 0));
}

const INTENT_SET: RecipeIntentSet = {
  recipes: Array.from({ length: RECIPES }, (_, r) => ({ id: `r${r}`, when: [`when ${r}`], what: `what ${r}` })),
  intents: [
    ...Array.from({ length: RECIPES * INTENTS_PER_RECIPE }, (_, i) => ({
      text: `intent ${i}`,
      expectedRecipeId: `r${i % RECIPES}`,
    })),
    ...Array.from({ length: NO_MATCH_INTENTS }, (_, i) => ({ text: `nothing ${i}`, expectedRecipeId: null })),
  ],
};

/** Every matched intent sits on its recipe; unrelated pairs score about 0.2. */
function onnxVectors(): RecipeRuntimeVectors {
  return {
    intentVectors: INTENT_SET.intents.map((intent, i) =>
      intent.expectedRecipeId === null ? vector({ [SPARE]: 1, 0: 0.01 }) : vector({ [i % RECIPES]: 1 }),
    ),
    recipeVectors: INTENT_SET.recipes.map((_, r) => vector({ [r]: 1 })),
    whenVectors: INTENT_SET.recipes.map((_, r) => ({ recipeIndex: r, vector: vector({ [r]: 1 }, 0.2) })),
  };
}

function withIntentVectors(replacements: Record<number, number[]>): RecipeRuntimeVectors {
  const vectors = onnxVectors();
  return { ...vectors, intentVectors: vectors.intentVectors.map((v, i) => replacements[i] ?? v) };
}

/** Top-1 moves to recipe `r1` while the score stays under `possible`. */
const FAINT_OTHER = vector({ [SPARE]: 1, 1: 0.01 });

describe("compareRecipeRuntimes", () => {
  it("agrees when the two runtimes return identical vectors", () => {
    const comparison = compareRecipeRuntimes(INTENT_SET, onnxVectors(), onnxVectors());

    expect(comparison.verdict).toBe("AGREE");
    expect(comparison.failures).toEqual([]);
    expect(comparison.cosine.min).toBeCloseTo(1, 12);
    expect(comparison.cosine.median).toBeCloseTo(1, 12);
    expect(comparison.cosine.p5).toBeCloseTo(1, 12);
    expect(comparison.differingTop1).toBe(0);
    expect(comparison.matchedIntents).toBe(80);
    expect(comparison.gguf.top1).toBe(80);
    expect(comparison.gguf.atPossible).toEqual({ right: 80, wrong: 0, noMatch: 0 });
    expect(comparison.gguf.atConfident).toEqual({ right: 80, wrong: 0, noMatch: 0 });
    expect(comparison.gguf.calibration).toEqual(comparison.onnx.calibration);
  });

  it("disagrees when the runtime permutes the recipe vectors", () => {
    const vectors = onnxVectors();
    const permuted = { ...vectors, recipeVectors: [...vectors.recipeVectors.slice(1), vectors.recipeVectors[0]] };

    const comparison = compareRecipeRuntimes(INTENT_SET, vectors, permuted);

    expect(comparison.verdict).toBe("DISAGREE");
    expect(comparison.differingTop1).toBe(80);
    expect(comparison.gguf.top1).toBe(0);
    // The recipes' own lines contradict the moved documents, so no answer is confident.
    expect(comparison.gguf.atConfident.wrong).toBe(0);
  });

  it("disagrees when the runtime's vectors are noisy", () => {
    const vectors = onnxVectors();
    const noisy = (v: number[]) => v.map((x, i) => (i === DIMENSIONS - 1 ? 1 : x));
    const gguf = {
      intentVectors: vectors.intentVectors.map(noisy),
      recipeVectors: vectors.recipeVectors.map(noisy),
      whenVectors: vectors.whenVectors.map((w) => ({ ...w, vector: noisy(w.vector) })),
    };

    const comparison = compareRecipeRuntimes(INTENT_SET, vectors, gguf);

    expect(comparison.cosine.median).toBeLessThan(0.99);
    expect(comparison.verdict).toBe("DISAGREE");
    expect(comparison.failures.join("\n")).toMatch(/median cosine/);
  });

  it("tolerates 2 differing top-1 answers and not 3", () => {
    const two = withIntentVectors({ 0: FAINT_OTHER, 10: FAINT_OTHER });
    const three = withIntentVectors({ 0: FAINT_OTHER, 10: FAINT_OTHER, 20: FAINT_OTHER });

    expect(compareRecipeRuntimes(INTENT_SET, onnxVectors(), two).verdict).toBe("AGREE");
    const comparison = compareRecipeRuntimes(INTENT_SET, onnxVectors(), three);
    expect(comparison.differingTop1).toBe(3);
    expect(comparison.failures).toEqual([expect.stringMatching(/top-1/)]);
  });

  it("disagrees when the GGUF side gives a no-match intent a confident answer", () => {
    const comparison = compareRecipeRuntimes(INTENT_SET, onnxVectors(), withIntentVectors({ 80: vector({ 0: 1 }) }));

    expect(comparison.gguf.atConfident.noMatch).toBe(1);
    expect(comparison.onnx.atConfident.noMatch).toBe(0);
    expect(comparison.failures).toEqual([expect.stringMatching(/no-match/)]);
  });

  it("disagrees when the GGUF side delivers one wrong recipe as confident", () => {
    const comparison = compareRecipeRuntimes(INTENT_SET, onnxVectors(), withIntentVectors({ 0: vector({ 1: 1 }) }));

    expect(comparison.gguf.atConfident.wrong).toBe(1);
    expect(comparison.failures).toEqual([expect.stringMatching(/wrong recipe/)]);
  });

  it("disagrees when fewer than 68 right answers reach possible on the GGUF side", () => {
    const faint = Object.fromEntries(
      Array.from({ length: 13 }, (_, i) => [i, vector({ [SPARE]: 1, [i % RECIPES]: 0.01 })]),
    );

    const comparison = compareRecipeRuntimes(INTENT_SET, onnxVectors(), withIntentVectors(faint));

    expect(comparison.gguf.atPossible.right).toBe(67);
    expect(comparison.failures).toEqual([expect.stringMatching(/67 right/)]);
  });

  it("refuses runtimes of different dimensions", () => {
    const vectors = onnxVectors();
    const short = { ...vectors, intentVectors: vectors.intentVectors.map((v) => v.slice(1)) };

    expect(() => compareRecipeRuntimes(INTENT_SET, vectors, short)).toThrow(/dimensions/);
  });
});

describe("renderRecipeRuntimeComparison", () => {
  it("ends with the verdict line", () => {
    const report = renderRecipeRuntimeComparison(compareRecipeRuntimes(INTENT_SET, onnxVectors(), onnxVectors()));

    expect(report.trimEnd().split("\n").at(-1)).toBe("AGREE");
  });
});

describe("embedRecipeRuntime", () => {
  it("embeds intents, joined when + what documents and when lines", async () => {
    const batches: string[][] = [];
    const embedder = {
      embedBatch: async (texts: string[]) => {
        batches.push(texts);
        return texts.map((text) => ({ embedding: [text.length], dimensions: 1 }));
      },
    };
    const intentSet: RecipeIntentSet = {
      recipes: [{ id: "a", when: ["first", "second"], what: "rule" }],
      intents: [{ text: "do it", expectedRecipeId: "a" }],
    };

    const vectors = await embedRecipeRuntime(intentSet, embedder);

    expect(batches).toEqual([["do it"], ["first\nsecond\nrule"], ["first", "second"]]);
    expect(vectors.whenVectors).toEqual([
      { recipeIndex: 0, vector: [5] },
      { recipeIndex: 0, vector: [6] },
    ]);
  });
});

describe("the committed fixture as the ONNX side", () => {
  it("decodes to the same texts and vectors as the suite's loader", () => {
    const fixture = loadRecipeFixture();
    const intentSet = readRecipeIntentSet();
    const onnx = readOnnxVectors(parseCompareArguments(["--llama-url", "http://h:1"]).onnxVectorsPath, intentSet);

    expect(onnx.model).toBe("ibm-granite/granite-embedding-english-r2");
    expect(intentSet).toEqual({ recipes: fixture.recipes, intents: fixture.intents });
    expect(onnx.vectors.intentVectors).toEqual(fixture.intentVectors);
    expect(onnx.vectors.recipeVectors).toEqual(fixture.recipeVectors);
    expect(onnx.vectors.whenVectors).toEqual(fixture.whenVectors);
  });

  it("agrees with itself on the measured fixture", () => {
    const intentSet = readRecipeIntentSet();
    const { vectors } = readOnnxVectors(
      parseCompareArguments(["--llama-url", "http://h:1"]).onnxVectorsPath,
      intentSet,
    );

    expect(compareRecipeRuntimes(intentSet, vectors, vectors).verdict).toBe("AGREE");
  });
});

describe("parseCompareArguments", () => {
  it("reads the server url, the vector file and --json", () => {
    expect(parseCompareArguments(["--llama-url", "http://h:1", "--onnx-vectors", "v.json", "--json"])).toEqual({
      llamaUrl: "http://h:1",
      onnxVectorsPath: "v.json",
      json: true,
    });
  });

  it("requires --llama-url", () => {
    expect(() => parseCompareArguments(["--json"])).toThrow(/--llama-url/);
  });
});
