/**
 * The `recipeTriggers` review section (bd tea-rags-mcp-hyp8y.1.10): a trigger
 * literal in an added line of a file the recipe's area covers.
 */
import { describe, expect, it, vi } from "vitest";

import type { DiffScopeRead } from "../../../../../../src/core/api/internal/ops/diff-scope-reader.js";
import {
  recipeTriggersSectionProvider,
  REVIEW_SECTION_PROVIDERS,
  reviewSectionIds,
  type IndexedRecipe,
  type ReviewRecipeCollection,
  type ReviewSectionContext,
} from "../../../../../../src/core/api/internal/ops/review-sections/index.js";
import type { RecipeTriggersSectionResult } from "../../../../../../src/core/api/public/dto/review.js";
import type { RecipePayload } from "../../../../../../src/core/contracts/types/recipe.js";

const RETRY = "docs/recipes/retry.md";
const CLIENT = "src/adapters/client.ts";

function recipe(relativePath: string, overrides: Partial<RecipePayload> = {}): IndexedRecipe {
  return {
    relativePath,
    recipe: {
      when: ["call a remote service"],
      what: `rule of ${relativePath}`,
      triggers: ["fetch("],
      tags: [],
      paths: ["src/**"],
      ...overrides,
    },
  };
}

function collection(name: string, overrides: Partial<ReviewRecipeCollection> = {}): ReviewRecipeCollection {
  return {
    name,
    collectionName: `code_${name}`,
    admits: (relPath) => /(^|\/)recipes\/.*\.md$/.test(relPath),
    ...overrides,
  };
}

interface Change {
  /** The tree after the change; a path listed in `scope.files` and absent here cannot be read. */
  texts: Record<string, string>;
  added: Record<string, { start: number; end: number }[]>;
  recipes?: Record<string, IndexedRecipe[]>;
  collections?: ReviewRecipeCollection[];
  existing?: string[];
}

function contextOf({ texts, added, recipes = {}, collections, existing }: Change): ReviewSectionContext {
  const files = Object.keys(added);
  return {
    scope: {
      workTree: "/w",
      mergeBase: "mb",
      files,
      addedRanges: new Map(Object.entries(added)),
    } as unknown as DiffScopeRead,
    readTreeFileText: (relPath: string) => texts[relPath],
    treePathExists: (relPath: string) => (existing ?? Object.keys(texts)).includes(relPath),
    recipeCollections: collections ?? Object.keys(recipes).map((name) => collection(name)),
    readRecipes: vi.fn(async (collectionName: string) => recipes[collectionName.replace("code_", "")] ?? []),
  } as unknown as ReviewSectionContext;
}

async function run(change: Change): Promise<RecipeTriggersSectionResult> {
  return (await recipeTriggersSectionProvider.run(contextOf(change))) as RecipeTriggersSectionResult;
}

const ONE_CALL = { texts: { [CLIENT]: "import x;\nfetch(url);\n" }, added: { [CLIENT]: [{ start: 2, end: 2 }] } };

describe("recipeTriggers — port contract", () => {
  it("is registered, so the sections enum names it", () => {
    expect(REVIEW_SECTION_PROVIDERS).toContain(recipeTriggersSectionProvider);
    expect(reviewSectionIds).toContain("recipeTriggers");
  });

  it("is in the default set only for a project with a recipes collection", () => {
    const inDefaultSet = recipeTriggersSectionProvider.isInDefaultSet;
    expect(inDefaultSet?.({})).toBe(false);
    expect(inDefaultSet?.({ recipeCollections: [] })).toBe(false);
    expect(inDefaultSet?.({ recipeCollections: [collection("recipes")] })).toBe(true);
  });

  it("judges the change as one", () => {
    expect(recipeTriggersSectionProvider.judgesWholeChange).toBe(true);
  });

  it("is not built, with a reason, for a project without a recipes collection", () => {
    expect(recipeTriggersSectionProvider.isBuilt(contextOf({ texts: {}, added: {} }))).toEqual({
      built: false,
      reason: "the project has no collection of type recipes",
    });
  });

  it("is not built, naming the collection, when the only one is declared and not indexed", () => {
    const context = contextOf({
      texts: {},
      added: {},
      collections: [collection("rules", { collectionName: undefined })],
    });
    expect(recipeTriggersSectionProvider.isBuilt(context)).toEqual({ built: false, reason: "rules: not indexed" });
  });
});

describe("recipeTriggers — rows", () => {
  it("unchecked: the recipe has a check and the file after the change lacks it", async () => {
    const result = await run({ ...ONE_CALL, recipes: { recipes: [recipe(RETRY, { check: "withRetry(" })] } });
    expect(result.rows).toEqual([
      {
        relativePath: CLIENT,
        line: 2,
        trigger: "fetch(",
        kind: "unchecked",
        recipe: RETRY,
        what: `rule of ${RETRY}`,
      },
    ]);
  });

  it("unverifiable: the recipe declares no check", async () => {
    const result = await run({ ...ONE_CALL, recipes: { recipes: [recipe(RETRY)] } });
    expect(result.rows.map(({ kind }) => kind)).toEqual(["unverifiable"]);
  });

  it("no row when the check is anywhere in the file, an unchanged line included", async () => {
    const result = await run({
      texts: { [CLIENT]: "withRetry(call);\nfetch(url);\n" },
      added: { [CLIENT]: [{ start: 2, end: 2 }] },
      recipes: { recipes: [recipe(RETRY, { check: "withRetry(" })] },
    });
    expect(result.rows).toEqual([]);
  });

  it("no row for a trigger on a line the change did not add", async () => {
    const result = await run({
      texts: { [CLIENT]: "fetch(url);\nadded();\n" },
      added: { [CLIENT]: [{ start: 2, end: 2 }] },
      recipes: { recipes: [recipe(RETRY)] },
    });
    expect(result.rows).toEqual([]);
  });

  it("one row per recipe, file and trigger, at the first added line holding it", async () => {
    const result = await run({
      texts: { [CLIENT]: "fetch(old);\n\nfetch(a);\nfetch(b);\naxios.get(c);\n" },
      added: { [CLIENT]: [{ start: 3, end: 5 }] },
      recipes: { recipes: [recipe(RETRY, { triggers: ["fetch(", "axios.", "fetch("] })] },
    });
    expect(result.rows.map(({ trigger, line }) => [trigger, line])).toEqual([
      ["fetch(", 3],
      ["axios.", 5],
    ]);
  });

  it("no row for a recipe whose area does not cover the file, or that declares no trigger", async () => {
    const result = await run({
      ...ONE_CALL,
      recipes: { recipes: [recipe(RETRY, { paths: ["web/**"] }), recipe("a.md", { triggers: [] })] },
    });
    expect(result.rows).toEqual([]);
  });

  it("skips a recipe for the other kind of change: added file = create, changed or moved = edit", async () => {
    const recipes = {
      recipes: [
        recipe("docs/recipes/create.md", { mode: "create" }),
        recipe("docs/recipes/edit.md", { mode: "edit" }),
        recipe("docs/recipes/any.md"),
      ],
    };
    const reported = async (addedFiles?: string[]) => {
      const context = contextOf({ ...ONE_CALL, recipes });
      if (addedFiles) (context.scope as { addedFiles?: ReadonlySet<string> }).addedFiles = new Set(addedFiles);
      const { rows } = (await recipeTriggersSectionProvider.run(context)) as RecipeTriggersSectionResult;
      return (rows ?? []).map((row) => row.recipe);
    };

    expect(await reported([CLIENT])).toEqual(["docs/recipes/any.md", "docs/recipes/create.md"]);
    expect(await reported([])).toEqual(["docs/recipes/any.md", "docs/recipes/edit.md"]);
    expect(await reported()).toEqual(["docs/recipes/any.md", "docs/recipes/edit.md"]);
  });

  it("lists rows by path, then line, then recipe", async () => {
    const other = "src/a.ts";
    const result = await run({
      texts: { [CLIENT]: "axios.x;\nfetch(url);\n", [other]: "fetch(url);\n" },
      added: { [CLIENT]: [{ start: 1, end: 2 }], [other]: [{ start: 1, end: 1 }] },
      recipes: {
        recipes: [recipe("b.md", { triggers: ["fetch(", "axios."] }), recipe("a.md")],
      },
    });
    expect(result.rows.map((row) => [row.relativePath, row.line, row.recipe])).toEqual([
      [other, 1, "a.md"],
      [other, 1, "b.md"],
      [CLIENT, 1, "b.md"],
      [CLIENT, 2, "a.md"],
      [CLIENT, 2, "b.md"],
    ]);
  });

  it("no row for a recipe file itself, nor for a deleted file", async () => {
    const result = await run({
      texts: { [RETRY]: "fetch(url)\n" },
      added: { [RETRY]: [{ start: 1, end: 1 }], "src/gone.ts": [{ start: 1, end: Number.MAX_SAFE_INTEGER }] },
      recipes: { recipes: [recipe(RETRY, { paths: ["**"] })] },
    });
    expect(result.rows).toEqual([]);
    expect(result.notJudged).toBeUndefined();
  });

  it("a file whose text cannot be read is notJudged, only when a recipe with triggers covers it", async () => {
    const result = await run({
      texts: {},
      existing: ["src/huge.ts", "web/huge.ts"],
      added: { "src/huge.ts": [{ start: 1, end: 9 }], "web/huge.ts": [{ start: 1, end: 9 }] },
      recipes: { recipes: [recipe(RETRY)] },
    });
    expect(result.notJudged).toEqual([{ relPath: "src/huge.ts", reason: "fileTextUnavailable" }]);
  });
});

describe("recipeTriggers — a trigger pattern", () => {
  const KILL = { regex: "process\\.kill\\([^,]+, 0\\)" };
  const probe = async (line: string, triggers: RecipePayload["triggers"]) =>
    run({
      texts: { [CLIENT]: `process.kill(old.pid, 0);\n${line}\n` },
      added: { [CLIENT]: [{ start: 2, end: 2 }] },
      recipes: { recipes: [recipe(RETRY, { triggers })] },
    });

  it("matches whatever the variable is called, on added lines only, and shows the pattern as the recipe writes it", async () => {
    const hit = await probe("  process.kill(record.pid, 0);", [KILL]);
    expect(hit.rows).toMatchObject([{ line: 2, trigger: "regex: process\\.kill\\([^,]+, 0\\)" }]);
    expect((await probe("process.kill(record.pid, 9);", [KILL])).rows).toEqual([]);
  });

  it("is case-sensitive", async () => {
    expect((await probe("PROCESS.KILL(pid, 0)", [KILL])).rows).toEqual([]);
  });

  it("gives one row for a pattern written twice, and one more for a literal on the same line", async () => {
    const { rows } = await probe("process.kill(pid, 0)", [KILL, { ...KILL }, "process.kill(pid, 0)"]);
    expect(rows.map(({ trigger }) => trigger)).toEqual(["process.kill(pid, 0)", "regex: process\\.kill\\([^,]+, 0\\)"]);
  });
});

describe("recipeTriggers — several collections", () => {
  it("reads every collection; a recipe two of them index makes one row", async () => {
    const shared = recipe(RETRY);
    const result = await run({ ...ONE_CALL, recipes: { one: [shared], two: [shared, recipe("other.md")] } });
    expect(result.rows.map((row) => row.recipe).sort()).toEqual([RETRY, "other.md"]);
  });

  it("answers from the indexed ones and names the one that is not", async () => {
    const context = contextOf({
      ...ONE_CALL,
      recipes: { one: [recipe(RETRY)] },
      collections: [collection("one"), collection("two", { collectionName: undefined })],
    });
    expect(recipeTriggersSectionProvider.isBuilt(context)).toEqual({ built: true });
    const result = (await recipeTriggersSectionProvider.run(context)) as RecipeTriggersSectionResult;
    expect(result.rows).toHaveLength(1);
    expect(result.reason).toBe("not built for two: not indexed");
  });

  it("is not built when no collection could be read: the failure is a reason, not an exception", async () => {
    const context = contextOf({ ...ONE_CALL, collections: [collection("one")] });
    context.readRecipes = async () => Promise.reject(new Error("qdrant down"));
    await expect(recipeTriggersSectionProvider.run(context)).resolves.toEqual({
      built: false,
      reason: "one: qdrant down",
    });
  });
});
