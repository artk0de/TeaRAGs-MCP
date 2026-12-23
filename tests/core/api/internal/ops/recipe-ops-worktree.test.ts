/** find_recipe addressed from a linked worktree (bd tea-rags-mcp-hyp8y.1.8): the index is the project's, the body the tree's. */
import { afterEach, expect, it } from "vitest";

import {
  createGitWorkingTreeFixture,
  type GitWorkingTreeFixture,
} from "../../../__helpers__/git-working-tree-fixture.js";
import { RecipeOps } from "../../../../../src/core/api/internal/ops/recipe-ops.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { encodeVector } from "../../../../../src/core/primitives/math/index.js";

let fixture: GitWorkingTreeFixture | undefined;
afterEach(() => fixture?.cleanup());

const RECIPE = "recipes/retry.md";
const fileOf = (body: string): Record<string, string> => ({ [RECIPE]: `---\nwhat: x\n---\n${body}\n` });

it("reads the body from the addressed worktree, by project + path and by path alone", async () => {
  fixture = createGitWorkingTreeFixture();
  const { mainRoot } = fixture;
  fixture.commit(mainRoot, fileOf("main body"));
  const worktree = fixture.addWorktree("feature");
  fixture.commit(worktree, fileOf("worktree body"));

  const entries = [
    { collectionName: "code_p", name: "p", path: mainRoot },
    {
      collectionName: "code_p__recipes",
      name: null,
      path: mainRoot,
      parent: "code_p",
      childName: "recipes",
      collectionType: "recipes",
    },
  ] as unknown as CollectionEntry[];
  const declaration: { name: string; type: "recipes"; enabled?: false } = { name: "recipes", type: "recipes" };
  const declarationRoots: string[] = [];
  const payload = {
    relativePath: RECIPE,
    recipe: { when: ["w"], what: "x", triggers: [], tags: [], strength: "must", paths: ["**"] },
  };
  const ops = new RecipeOps({
    qdrant: {
      search: async () => [{ id: "1", score: 0.9, payload }],
      async *scrollPayloadPages() {
        yield [{ id: "1", payload }];
      },
    },
    registry: {
      list: () => entries,
      get: (name: string) => entries.find((entry) => entry.collectionName === name) ?? null,
      findByName: (name: string) => entries.find((entry) => entry.name === name) ?? null,
      findByPath: (path: string) => entries.find((entry) => entry.path === path && !entry.parent) ?? null,
    },
    declarationsOf: (root) => {
      declarationRoots.push(root);
      return [declaration];
    },
    indexExists: async () => true,
    embeddings: {
      forCollection: async () =>
        ({
          embeddings: { embed: async () => ({ embedding: [1] }) },
          modelGuard: { ensureMatch: async () => undefined },
        }) as never,
    },
    statsCache: {
      load: () =>
        ({
          recipes: {
            calibration: { possible: 0.6, confident: 0.8, margin: 0, recipeCount: 9 },
            whenVectors: { [RECIPE]: [encodeVector([1])] },
            areaTags: [],
          },
        }) as never,
    },
  });
  const bodyAt = async (address: { project?: string; path?: string }) =>
    (await ops.findRecipe({ ...address, intent: "x" })).recipes[0].body;

  expect(await bodyAt({ project: "p" })).toBe("main body");
  expect(await bodyAt({ project: "p", path: worktree })).toBe("worktree body");
  expect(await bodyAt({ path: worktree })).toBe("worktree body");
  expect(declarationRoots).toEqual([mainRoot, worktree, worktree]);

  declaration.enabled = false;
  expect(await ops.findRecipe({ project: "p", intent: "x" })).toMatchObject({ reason: "noRecipeCollections" });
  await expect(ops.findRecipe({ project: "p", intent: "x", collection: "recipes" })).rejects.toMatchObject({
    code: "INPUT_SUB_COLLECTION_DISABLED",
  });
});
