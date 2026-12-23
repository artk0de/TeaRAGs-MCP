/** The optional `recipes` block of a stats file (bd tea-rags-mcp-hyp8y.1.8). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { StatsCache } from "../../../../src/core/adapters/filesystem/stats-cache.js";
import type { RecipeCollectionStats } from "../../../../src/core/contracts/types/recipe.js";
import type { CollectionSignalStats } from "../../../../src/core/contracts/types/trajectory.js";

const RECIPES: RecipeCollectionStats = {
  calibration: { possible: 0.767, confident: 0.824, margin: 0.1, recipeCount: 40 },
  areaTags: [{ paths: ["src/core/adapters/**"], tags: ["retry"] }],
};

function stats(recipes?: RecipeCollectionStats): CollectionSignalStats {
  return {
    computedAt: 1,
    perSignal: new Map(),
    perLanguage: new Map(),
    distributions: {
      totalFiles: 0,
      language: {},
      chunkType: {},
      documentation: { docs: 0, code: 0 },
      topAuthors: [],
      topBlameAuthors: [],
      othersCount: 0,
    },
    ...(recipes ? { recipes } : {}),
  };
}

describe("StatsCache recipes block", () => {
  let dir: string;
  let cache: StatsCache;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "stats-cache-recipes-"));
    cache = new StatsCache(dir);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips through save, load and clone", () => {
    cache.save("source", stats(RECIPES));
    cache.clone("source", "target");

    expect(cache.load("source")?.recipes).toEqual(RECIPES);
    expect(cache.load("target")?.recipes).toEqual(RECIPES);
  });

  it("a file without the block still loads, the block absent", () => {
    cache.save("plain", stats());

    const loaded = cache.load("plain");
    expect(loaded).not.toBeNull();
    expect(loaded).not.toHaveProperty("recipes");
  });
});
