/** find_recipe lookups without a sure rule: what is kept, for which project, and how it is read (bd tea-rags-mcp-hyp8y.5). */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createGitWorkingTreeFixture } from "../../../__helpers__/git-working-tree-fixture.js";
import { RecipeMissStore } from "../../../../../src/core/adapters/filesystem/recipe-miss-store.js";
import { listRecipeMisses } from "../../../../../src/core/api/internal/ops/recipe-miss-ops.js";
import { RecipeOps } from "../../../../../src/core/api/internal/ops/recipe-ops.js";
import type { RecipePayload } from "../../../../../src/core/contracts/types/recipe.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { encodeVector } from "../../../../../src/core/primitives/math/index.js";

const RECIPE = "recipes/retry.md";

describe("recipe misses", () => {
  let root: string;
  let dataDir: string;
  let missStore: RecipeMissStore;
  let entries: CollectionEntry[];
  let hasRecipes: boolean;
  /** Similarity of the project's one recipe to every intent: 0.6 makes it possible, 0.8 confident. */
  let score: number;
  let recipe: Partial<RecipePayload>;

  const registry = {
    list: () => entries,
    get: (name: string) => entries.find((entry) => entry.collectionName === name) ?? null,
    findByName: (name: string) => entries.find((entry) => entry.name === name) ?? null,
    findByPath: (path: string) => entries.find((entry) => entry.path === path && !entry.parent) ?? null,
  };

  function register(collectionName: string, name: string, path: string, worktreeOf?: string): void {
    entries.push(
      { collectionName, name, path, ...(worktreeOf && { worktreeOf }) } as unknown as CollectionEntry,
      {
        collectionName: `${collectionName}__recipes`,
        name: null,
        path,
        parent: collectionName,
        childName: "recipes",
        collectionType: "recipes",
      } as unknown as CollectionEntry,
    );
  }

  function ops(misses: Pick<RecipeMissStore, "record"> = missStore): RecipeOps {
    const payload = {
      relativePath: RECIPE,
      recipe: { when: ["w"], what: "rule", triggers: [], tags: ["t"], paths: ["**"], ...recipe },
    };
    return new RecipeOps({
      qdrant: {
        search: async () => [{ id: "1", score, payload }],
        async *scrollPayloadPages() {
          yield [{ id: "1", payload }];
        },
      },
      registry,
      declarationsOf: () => (hasRecipes ? [{ name: "recipes", type: "recipes" }] : []),
      indexExists: async () => true,
      embeddings: {
        forCollection: async () =>
          ({
            embeddings: { embed: async () => ({ embedding: [1, 0] }), embedBatch: async () => [{ embedding: [1, 0] }] },
            modelGuard: { ensureMatch: async () => undefined },
          }) as never,
      },
      statsCache: {
        load: () =>
          ({
            recipes: {
              calibration: { possible: 0.6, confident: 0.8, margin: 0, recipeCount: 9 },
              whenVectors: { [RECIPE]: [encodeVector([score, Math.sqrt(1 - score * score)])] },
              areaTags: [],
            },
          }) as never,
      },
      misses,
    });
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "misses-tree-")));
    dataDir = mkdtempSync(join(tmpdir(), "misses-data-"));
    missStore = new RecipeMissStore(dataDir);
    entries = [];
    register("code_p", "p", root);
    hasRecipes = true;
    score = 0.3;
    recipe = {};
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("keeps a lookup answered none with its intent, path, mode and date", async () => {
    const before = new Date().toISOString();

    await ops().findRecipe({ project: "p", intent: "  add a retry " });
    recipe = { paths: ["lib/**"] };
    await ops().findRecipe({ project: "p", intent: "add a retry", relativePath: "./src/new.ts" });

    const misses = missStore.list("code_p");
    expect(misses).toEqual([
      {
        intent: "add a retry",
        relativePath: "src/new.ts",
        mode: "create",
        match: "none",
        recordedAt: expect.any(String),
      },
      { intent: "add a retry", match: "none", recordedAt: expect.any(String) },
    ]);
    expect(misses[0].recordedAt >= before && misses[0].recordedAt <= new Date().toISOString()).toBe(true);
  });

  it("keeps a lookup answered possible with the first recipe listed", async () => {
    await ops().findRecipe({ project: "p", intent: "a", relativePath: "src/new.ts" });
    score = 0.7;
    await ops().findRecipe({ project: "p", intent: "b" });

    expect(missStore.list("code_p")).toMatchObject([
      { intent: "b", match: "possible", firstRecipe: RECIPE },
      { intent: "a", match: "possible", firstRecipe: RECIPE },
    ]);
  });

  it("keeps no confident answer, tag listing, refused request or project without recipes", async () => {
    await ops().findRecipe({ project: "p", tag: "t" });
    await ops().findRecipe({ project: "p", tag: "absent" });
    await expect(ops().findRecipe({ project: "p", intent: "a", limit: 0 })).rejects.toThrow();
    score = 0.9;
    await ops().findRecipe({ project: "p", intent: "sure" });
    score = 0.3;
    hasRecipes = false;
    await ops().findRecipe({ project: "p", intent: "no collection" });
    hasRecipes = true;
    await ops().findRecipe({ project: "p", intent: "reviewed", mode: "review", relativePath: "src/a.ts" });

    expect(missStore.list("code_p")).toEqual([]);
    // The recorder itself works here, so the empty list above means something.
    hasRecipes = true;
    await ops().findRecipe({ project: "p", intent: "kept" });
    expect(missStore.list("code_p")).toHaveLength(1);
  });

  it("stores no path from outside the tree and an absolute one inside it as relative", async () => {
    await ops().findRecipe({ project: "p", intent: "inside", relativePath: join(root, "src/a.ts") });
    await ops().findRecipe({ project: "p", intent: "outside", relativePath: join(dataDir, "a.ts") });
    await ops().findRecipe({ project: "p", intent: "above", relativePath: "../secret/a.ts" });

    expect(missStore.list("code_p").map(({ intent, relativePath }) => [intent, relativePath])).toEqual([
      ["above", undefined],
      ["outside", undefined],
      ["inside", "src/a.ts"],
    ]);
  });

  it("answers as usual when the entry cannot be written or the file is not readable", async () => {
    const failing = {
      record: () => {
        throw new Error("disk full");
      },
    };
    const answer = await ops({ record: () => undefined }).findRecipe({ project: "p", intent: "x" });
    expect(await ops(failing).findRecipe({ project: "p", intent: "x" })).toEqual(answer);

    const file = RecipeMissStore.pathFor(dataDir, "code_p");
    writeFileSync(file, "kept");
    chmodSync(file, 0o000);
    expect(await ops().findRecipe({ project: "p", intent: "x" })).toEqual(answer);
  });

  it("writes lookups from a linked worktree into the parent project's file, cloned index or not", async () => {
    const fixture = createGitWorkingTreeFixture();
    try {
      entries = [];
      register("code_p", "p", fixture.mainRoot);
      const plain = fixture.addWorktree("plain");
      const cloned = fixture.addWorktree("cloned");
      register("code_wt", "p-worktree-cloned", cloned, "code_p");
      register("code_orphan", "p-worktree-orphan", root, "code_gone");

      await ops().findRecipe({ path: plain, intent: "plain" });
      await ops().findRecipe({ project: "p-worktree-cloned", path: cloned, intent: "cloned" });
      await ops().findRecipe({ project: "p-worktree-orphan", intent: "orphan" });

      expect(missStore.list("code_p").map(({ intent }) => intent)).toEqual(["cloned", "plain"]);
      expect(missStore.list("code_wt")).toEqual([]);
      expect(missStore.list("code_orphan")).toHaveLength(1);
      const read = (address: { project?: string; path?: string }) =>
        listRecipeMisses({ registry, missStore }, address).misses.map(({ intent }) => intent);
      expect(read({ project: "p-worktree-cloned" })).toEqual(["cloned", "plain"]);
      expect(read({ path: plain })).toEqual(["cloned", "plain"]);
    } finally {
      fixture.cleanup();
    }
  });

  describe("listRecipeMisses", () => {
    const read = (request: { project?: string; path?: string; limit?: number }) =>
      listRecipeMisses({ registry, missStore }, request);

    beforeEach(() => {
      for (const intent of ["a", "b", "c"]) {
        missStore.record("code_p", { intent, match: "none", recordedAt: "2026-12-24" });
      }
    });

    it("reads the newest first up to the limit and says how many there are", () => {
      const report = read({ project: "p", limit: 2 });

      expect([report.project, report.total, report.misses.map(({ intent }) => intent)]).toEqual(["p", 3, ["c", "b"]]);
      expect(read({ path: root }).misses).toHaveLength(3);
    });

    it("refuses an unknown project, a path without an index and an unusable limit", () => {
      const unindexed = join(root, "elsewhere");
      mkdirSync(unindexed);
      expect(() => read({ project: "nope" })).toThrow(
        expect.objectContaining({ code: "INPUT_PROJECT_NOT_REGISTERED" }),
      );
      expect(() => read({ path: unindexed })).toThrow(
        expect.objectContaining({ code: "EXPLORE_COLLECTION_NOT_FOUND" }),
      );
      expect(() => read({ project: "p", limit: 0 })).toThrow(
        expect.objectContaining({ code: "INPUT_INVALID_PARAMETER" }),
      );
    });
  });
});
