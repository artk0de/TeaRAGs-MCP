/** The circumstance of a change (bd tea-rags-mcp-hyp8y.11): what `find_recipe` asks the component-wide rules with. */
import { describe, expect, it } from "vitest";

import type { RecipeCollectionStats } from "../../../../../src/core/contracts/types/recipe.js";
import {
  changeCircumstancesOf,
  rankRecipesByCircumstance,
  type RecipeCandidate,
} from "../../../../../src/core/domains/explore/recipes/index.js";
import { encodeVector } from "../../../../../src/core/primitives/math/index.js";

describe("changeCircumstancesOf", () => {
  it("names a new component of every folder above a new file", () => {
    expect(changeCircumstancesOf("app/services/billing/refund.rb", "create")).toEqual([
      "a new app",
      "a new service",
      "a new billing",
    ]);
  });

  it("names a change to an existing one for an edit, and both when the kind of change is unknown", () => {
    expect(changeCircumstancesOf("jobs/a.rb", "edit")).toEqual(["change an existing job"]);
    expect(changeCircumstancesOf("jobs", undefined)).toEqual(["a new job", "change an existing job"]);
  });

  it("reads a folder name as a singular noun in plain words, each once", () => {
    const nounsOf = (path: string): string[] =>
      changeCircumstancesOf(`${path}/x.ts`, "create").map((text) => text.replace("a new ", ""));

    expect(nounsOf("repositories/order-lines/orderLines/order_lines")).toEqual(["repository", "order line"]);
    expect(nounsOf("classes/patches/address/status/analysis")).toEqual([
      "class",
      "patch",
      "address",
      "status",
      "analysis",
    ]);
    expect(nounsOf("./src/[id]/__tests__/42")).toEqual(["src", "id", "test"]);
  });

  it("has nothing to say about a file at the root", () => {
    expect(changeCircumstancesOf("Rakefile.rb", "edit")).toEqual([]);
    expect(changeCircumstancesOf(".", undefined)).toEqual([]);
  });
});

describe("rankRecipesByCircumstance", () => {
  const candidate = (relativePath: string, when: string[]): RecipeCandidate => ({
    collection: "recipes",
    relativePath,
    score: 0,
    recipe: { when, what: relativePath, triggers: [], tags: [], paths: ["**"] },
  });
  const statsOf = (whenVectors: Record<string, string[]>): RecipeCollectionStats => ({
    calibration: { possible: 0.6, confident: 0.8, margin: 0, recipeCount: 10 },
    whenVectors,
    areaTags: [],
  });
  const LIFECYCLE = encodeVector([1, 0]);
  const TOPIC = encodeVector([0, 1]);

  it("puts a rule that is about the component in every line before one that mentions it once", () => {
    const wide = candidate("wide.md", ["a service is created", "a service is extended"]);
    const once = candidate("once.md", ["a service is created", "round money"]);

    const ranked = rankRecipesByCircumstance(
      [once, wide],
      [[0.9, 0.1]],
      statsOf({ "once.md": [encodeVector([0.9, 0.1]), TOPIC], "wide.md": [LIFECYCLE, LIFECYCLE] }),
    );

    expect(ranked.map(({ relativePath }) => relativePath)).toEqual(["wide.md", "once.md"]);
  });

  it("lets the folder that names the component best decide, and keeps the line closest to it", () => {
    const rule = candidate("a.md", ["round money", "a service is created"]);
    const rival = candidate("b.md", ["x"]);

    const ranked = rankRecipesByCircumstance(
      [rival, rule],
      [
        [0, -1],
        [1, 0],
      ],
      statsOf({ "a.md": [encodeVector([0.6, 0.8]), LIFECYCLE], "b.md": [encodeVector([0.5, 0.866])] }),
    );

    expect(ranked[0]).toMatchObject({ relativePath: "a.md", closestWhen: "a service is created" });
  });

  it("ranks nothing without a circumstance, without thresholds, or for a recipe without stored lines", () => {
    const rule = candidate("a.md", ["w"]);

    expect(rankRecipesByCircumstance([rule], [], statsOf({ "a.md": [LIFECYCLE] }))).toEqual([]);
    expect(rankRecipesByCircumstance([rule], [[1, 0]], undefined)).toEqual([]);
    expect(rankRecipesByCircumstance([rule], [[1, 0]], statsOf({}))).toEqual([]);
  });
});
