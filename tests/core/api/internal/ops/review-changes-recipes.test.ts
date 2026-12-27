/**
 * `recipeTriggers` through the review orchestration (bd tea-rags-mcp-hyp8y.1.10):
 * when the default set lists it, and that the per-owner partition neither
 * repeats nor drops its rows. Real git, so moved, deleted and untracked files
 * are read as production reads them.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { copyGitRepoTemplate } from "../../../__helpers__/git-repo-template.js";
import { ReviewChangesOps } from "../../../../../src/core/api/internal/ops/review-changes-ops.js";
import type { IndexedRecipe } from "../../../../../src/core/api/internal/ops/review-sections/index.js";
import type {
  RecipeReviewSectionResult,
  RecipeTriggersSectionResult,
  ReviewChangesResult,
} from "../../../../../src/core/api/public/dto/review.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";

const CODE = "src/client.ts";
const MOVED = "src/old.ts";
const GUIDE = "docs/guide.md";
const RECIPE = "docs/recipes/retry.md";

const isRecipe = (relPath: string) => /(^|\/)recipes\/.*\.md$/.test(relPath);
const isDoc = (relPath: string) => relPath.endsWith(".md") && !isRecipe(relPath);

/** Covers code and docs alike; its triggers stand in both. */
const RETRY: IndexedRecipe = {
  relativePath: RECIPE,
  recipe: {
    when: ["call a remote service"],
    what: "Retry remote calls",
    triggers: ["fetch("],
    tags: [],
    paths: ["**"],
  },
};
const STYLE: IndexedRecipe = {
  relativePath: "docs/recipes/style.md",
  recipe: { ...RETRY.recipe, what: "Name the request", paths: ["src/**"] },
};

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@x",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@x",
    },
  });
}

function lexiconOpsStub() {
  return {
    getNamingLexicon: vi.fn().mockResolvedValue({
      review: { workTree: "", base: "HEAD", mergeBase: "mb", changedFiles: 1, checked: 1, findings: [], notJudged: 0 },
    }),
  };
}

type Child = "docs" | "recipes";

describe("ReviewChangesOps — recipeTriggers (bd tea-rags-mcp-hyp8y.1.10)", () => {
  let dir: string;
  let repo: string;

  const write = (relPath: string, text: string) => {
    mkdirSync(dirname(join(repo, relPath)), { recursive: true });
    writeFileSync(join(repo, relPath), text);
  };

  beforeEach(() => {
    dir = realpathSync(
      copyGitRepoTemplate(
        "review-changes-recipes:init",
        (root) => {
          const built = join(root, "repo");
          mkdirSync(join(built, "src"), { recursive: true });
          mkdirSync(join(built, "docs/recipes"), { recursive: true });
          git(built, "init", "-q", "-b", "main");
          git(built, "config", "maintenance.auto", "false");
          writeFileSync(join(built, CODE), "export const a = 1;\n");
          writeFileSync(join(built, MOVED), `fetch(kept);\n${"export const line = 1;\n".repeat(12)}`);
          writeFileSync(join(built, GUIDE), "# Guide\n");
          writeFileSync(join(built, RECIPE), "# Retry\n");
          git(built, "add", "-A");
          git(built, "commit", "-q", "-m", "init");
        },
        { prefix: "review-changes-recipes-", refreshIndex: false },
      ).root,
    );
    repo = join(dir, "repo");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function setup(
    options: {
      children?: Child[];
      declared?: Child[] | "unreadable";
      indexed?: (collectionName: string) => boolean;
    } = {},
  ) {
    const { children = [], indexed = () => true } = options;
    const parent = { collectionName: "code_main", path: repo, name: "proj" } as CollectionEntry;
    const entries = [
      parent,
      ...children.map(
        (name) =>
          ({
            collectionName: `code_${name}`,
            path: repo,
            name: null,
            parent: "code_main",
            childName: name,
            collectionType: name,
            scope: { include: [name === "recipes" ? "**/recipes/**/*.md" : "**/*.md"], exclude: [] },
          }) as unknown as CollectionEntry,
      ),
    ];
    const declared = options.declared ?? children;
    const readRecipes = vi.fn(async () => [RETRY, STYLE]);
    const acquireReader = vi.fn(async () => {
      throw new Error("no database");
    });
    const ops = new ReviewChangesOps({
      pool: { acquireReader, hasDatabase: () => false },
      lexiconOps: lexiconOpsStub(),
      collectionRegistry: {
        get: (name: string) => entries.find((entry) => entry.collectionName === name) ?? null,
        list: () => entries,
        findByName: (name: string) => (name === "proj" ? parent : null),
        findByPath: () => null,
      },
      windowMonths: 6,
      collectionRoute: (name: string) =>
        children.length === 0
          ? undefined
          : name === "code_recipes"
            ? isRecipe
            : name === "code_docs"
              ? isDoc
              : (relPath: string) => !children.some((child) => (child === "docs" ? isDoc : isRecipe)(relPath)),
      indexExists: async (name: string) => indexed(name),
      collectionDeclarationsOf: () =>
        declared === "unreadable"
          ? undefined
          : declared.map((name) => ({
              name,
              type: name,
              include: [name === "recipes" ? "**/recipes/**/*.md" : "**/*.md"],
              exclude: [],
            })),
      readRecipes,
      readTreeFileText: (root: string, relPath: string) =>
        existsSync(join(root, relPath)) ? readFileSync(join(root, relPath), "utf8") : undefined,
      treePathExists: (root: string, relPath: string) => existsSync(join(root, relPath)),
    });
    return { ops, readRecipes };
  }

  const triggersOf = (result: ReviewChangesResult) =>
    result.review.sections.recipeTriggers as RecipeTriggersSectionResult;
  const reviewOf = (result: ReviewChangesResult) => result.review.sections.recipeReview as RecipeReviewSectionResult;
  const request = { project: "proj" };

  describe("the default set", () => {
    it("a project without recipes: the answer is byte-identical to one that never heard of them", async () => {
      write(CODE, "fetch(url);\n");
      const { ops, readRecipes } = setup({ children: ["docs"] });

      const byDefault = await ops.reviewChanges(request);
      const sixSections = await ops.reviewChanges({
        ...request,
        sections: ["naming", "incompleteChange", "cohesion", "architecture", "norms", "docReferences"],
      });

      expect(byDefault.review.sections).not.toHaveProperty("recipeTriggers");
      expect(JSON.stringify(byDefault)).toBe(JSON.stringify(sixSections));
      expect(readRecipes).not.toHaveBeenCalled();
    });

    it("a project with a recipes collection: listed last, beside the other sections", async () => {
      write(CODE, "fetch(url);\n");
      const result = await setup({ children: ["recipes"] }).ops.reviewChanges(request);
      expect(Object.keys(result.review.sections)).toEqual([
        "naming",
        "incompleteChange",
        "cohesion",
        "architecture",
        "norms",
        "docReferences",
        "recipeTriggers",
        "recipeReview",
      ]);
      expect(triggersOf(result)).toMatchObject({ built: true });
      expect(triggersOf(result).rows).toHaveLength(2);
    });

    it("named explicitly without a recipes collection: not built, with the reason", async () => {
      const result = await setup().ops.reviewChanges({ ...request, sections: ["recipeTriggers"] });
      expect(triggersOf(result)).toEqual({ built: false, reason: "the project has no collection of type recipes" });
    });

    it.each([
      ["never indexed", { declared: ["recipes"] as Child[] }],
      [
        "registered with its index gone",
        { children: ["recipes"] as Child[], indexed: (n: string) => n === "code_main" },
      ],
    ])("a declared collection %s: not built with the reason, the other sections still answer", async (_, options) => {
      write(CODE, "fetch(url);\n");
      const result = await setup(options).ops.reviewChanges(request);
      expect(triggersOf(result)).toEqual({ built: false, reason: "recipes: not indexed" });
      expect(result.review.sections.naming?.built).toBe(true);
    });

    it("an unreadable declaration falls back to the registered collections", async () => {
      write(CODE, "fetch(url);\n");
      const result = await setup({ children: ["recipes"], declared: "unreadable" }).ops.reviewChanges(request);
      expect(triggersOf(result).rows).toHaveLength(2);
    });

    it("a registered collection the project no longer declares is not read", async () => {
      const result = await setup({ children: ["recipes"], declared: [] }).ops.reviewChanges(request);
      expect(result.review.sections).not.toHaveProperty("recipeTriggers");
    });
  });

  describe("over the owner partition", () => {
    it("judges code and docs files once each, by path across owners, untagged", async () => {
      write(CODE, "fetch(url);\n");
      write(GUIDE, "# Guide\nfetch(url)\n");
      write(RECIPE, "# Retry\nfetch(url)\n");
      const { ops, readRecipes } = setup({ children: ["docs", "recipes"] });

      const result = await ops.reviewChanges(request);

      expect(triggersOf(result).rows).toEqual([
        expect.objectContaining({ relativePath: GUIDE, line: 2 }),
        expect.objectContaining({ relativePath: CODE, line: 1, recipe: RECIPE }),
        expect.objectContaining({ relativePath: CODE, line: 1, recipe: "docs/recipes/style.md" }),
      ]);
      expect(triggersOf(result).rows[0]).not.toHaveProperty("collection");
      expect(result.review.collections?.map(({ collection }) => collection)).toEqual(["main", "docs", "recipes"]);
      expect(readRecipes.mock.calls).toEqual([["code_recipes"]]);
    });

    it("the section alone keeps the whole-project envelope", async () => {
      write(CODE, "fetch(url);\n");
      write(GUIDE, "# Guide\nfetch(url)\n");
      const { ops } = setup({ children: ["docs", "recipes"] });
      const result = await ops.reviewChanges({ ...request, sections: ["recipeTriggers"] });
      expect(Object.keys(result.review.sections)).toEqual(["recipeTriggers"]);
      expect(triggersOf(result).rows).toHaveLength(3);
      expect(result.review.changedFiles).toBe(2);
      expect(result.review.collections).toHaveLength(2);
    });

    it("an explicit collection judges that collection's files only", async () => {
      write(CODE, "fetch(url);\n");
      write(GUIDE, "# Guide\nfetch(url)\n");
      const { ops } = setup({ children: ["docs", "recipes"] });
      const result = await ops.reviewChanges({ ...request, collection: "docs", path: repo });
      expect(triggersOf(result).rows.map(({ relativePath }) => relativePath)).toEqual([GUIDE]);
      expect(result.review.filesInOtherCollections).toEqual([{ collection: "main", relPaths: [CODE] }]);
    });
  });

  describe("recipeReview", () => {
    const CONDITION = ["the diff adds a remote call"];
    const reviewed = (relativePath: string, overrides: Partial<IndexedRecipe["recipe"]>): IndexedRecipe => ({
      relativePath,
      recipe: { ...RETRY.recipe, whenOnReview: CONDITION, ...overrides },
    });
    const reviewWith = async (recipes: IndexedRecipe[], options: Parameters<typeof setup>[0], files?: string[]) => {
      const { ops, readRecipes } = setup(options);
      readRecipes.mockResolvedValue(recipes);
      const result = await ops.reviewChanges({ ...request, ...(files ? { files } : {}) });
      return { result, readRecipes };
    };

    it("answers once for the whole change, untagged, from one read of the collection", async () => {
      write(CODE, "call();\n");
      write(GUIDE, "# Guide\ncall()\n");
      write(RECIPE, "# Retry\ncall()\n");
      const { result, readRecipes } = await reviewWith([reviewed(RECIPE, {}), STYLE], {
        children: ["docs", "recipes"],
      });
      expect(reviewOf(result)).toEqual({
        built: true,
        rows: [{ recipe: RECIPE, whenOnReview: CONDITION, fileCount: 2, files: [GUIDE, CODE] }],
        total: 1,
        withoutReviewCondition: 1,
      });
      expect(triggersOf(result).built).toBe(true);
      expect(readRecipes.mock.calls).toEqual([["code_recipes"]]);
    });

    it("reads anew for the next review", async () => {
      const { ops, readRecipes } = setup({ children: ["recipes"] });
      await ops.reviewChanges(request);
      await ops.reviewChanges(request);
      expect(readRecipes).toHaveBeenCalledTimes(2);
    });

    it("a moved file is an edit, an added one a create", async () => {
      renameSync(join(repo, MOVED), join(repo, "src/new.ts"));
      write("lib/added.ts", "export {};\n");
      const recipes = [reviewed("r/create.md", { mode: "create" }), reviewed("r/edit.md", { mode: "edit" })];
      const { result } = await reviewWith(recipes, { children: ["recipes"] });
      expect(reviewOf(result).rows.map(({ recipe, files }) => [recipe, files])).toEqual([
        ["r/create.md", ["lib/added.ts"]],
        ["r/edit.md", ["src/new.ts"]],
      ]);
    });

    it("a change that only deletes files has no row and no error, also when they are listed", async () => {
      rmSync(join(repo, MOVED));
      for (const files of [undefined, [MOVED]]) {
        const { result } = await reviewWith([reviewed(RECIPE, {}), STYLE], { children: ["recipes"] }, files);
        expect(reviewOf(result)).toEqual({ built: true, rows: [], total: 0, withoutReviewCondition: 0 });
      }
    });
  });

  describe("the kinds of change", () => {
    const rowsOf = async (files?: string[]) =>
      triggersOf(
        await setup({ children: ["recipes"] }).ops.reviewChanges({
          ...request,
          sections: ["recipeTriggers"],
          ...(files ? { files } : {}),
        }),
      ).rows;

    it("an untracked file counts as all lines added", async () => {
      write("lib/new.ts", "\nfetch(url);\n");
      expect(await rowsOf()).toEqual([expect.objectContaining({ relativePath: "lib/new.ts", line: 2 })]);
    });

    it("a deleted file makes no row, also when it is listed", async () => {
      rmSync(join(repo, MOVED));
      expect(await rowsOf()).toEqual([]);
      expect(await rowsOf([MOVED])).toEqual([]);
    });

    it.each(["staged", "untracked"])("a moved file (%s) is judged on the lines the change added", async (state) => {
      const moved = "src/new.ts";
      renameSync(join(repo, MOVED), join(repo, moved));
      if (state === "staged") git(repo, "add", "-A");
      expect(await rowsOf()).toEqual([]);

      write(moved, `${readFileSync(join(repo, moved), "utf8")}fetch(added);\n`);
      expect(await rowsOf()).toEqual([
        expect.objectContaining({ relativePath: moved, line: 14, recipe: RECIPE }),
        expect.objectContaining({ relativePath: moved, line: 14, recipe: "docs/recipes/style.md" }),
      ]);
    });
  });
});
