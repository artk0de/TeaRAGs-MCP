/** find_recipe (bd tea-rags-mcp-hyp8y.1.8): targets, zones across collections, area, tags, body. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EmbeddingProvider } from "../../../../../src/core/adapters/embeddings/base.js";
import { withTextPrefixes } from "../../../../../src/core/adapters/embeddings/prefixed-provider.js";
import { RecipeOps, type RecipeCollectionDeclaration } from "../../../../../src/core/api/internal/ops/recipe-ops.js";
import type { RecipeCalibration, RecipePayload } from "../../../../../src/core/contracts/types/recipe.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { encodeVector } from "../../../../../src/core/primitives/math/index.js";

interface StoredRecipe {
  relativePath: string;
  score: number;
  recipe: RecipePayload;
}

/** A line whose cosine with the embedded intent `[1, 0]` is `score`, so both halves of a recipe's score agree. */
const lineScoring = (score: number): string => encodeVector([score, Math.sqrt(1 - score * score)]);

const CALIBRATION: RecipeCalibration = { possible: 0.6, confident: 0.8, margin: 0, recipeCount: 10 };

function stored(relativePath: string, score: number, recipe: Partial<RecipePayload> = {}): StoredRecipe {
  return {
    relativePath,
    score,
    recipe: {
      when: ["w"],
      what: `rule of ${relativePath}`,
      triggers: [],
      tags: [],
      paths: ["**"],
      ...recipe,
    },
  };
}

describe("RecipeOps#findRecipe", () => {
  let root: string;
  let entries: CollectionEntry[];
  let declarations: RecipeCollectionDeclaration[] | undefined;
  let points: Record<string, StoredRecipe[]>;
  let calibrations: Record<string, RecipeCalibration | undefined>;
  /** Stored lines of a collection; absent → one line per point, agreeing with its document score. */
  let linesByPath: Record<string, Record<string, string[]> | undefined>;
  let identities: Record<string, string>;
  const embed = vi.fn(async (_text: string) => ({ embedding: [1, 0], dimensions: 2 }));
  /** The circumstances of a change; off the intent's axis, so by default they rank no recipe above another. */
  const embedBatch = vi.fn(async (texts: string[]) => texts.map(() => ({ embedding: [0, 1], dimensions: 2 })));
  const ensureMatch = vi.fn(async () => undefined);
  const forCollection = vi.fn();

  function declare(name: string, type: "recipes" | "docs", indexed = true): void {
    declarations?.push({ name, type });
    if (!indexed) return;
    entries.push({
      collectionName: `code_p__${name}`,
      name: null,
      path: root,
      parent: "code_p",
      childName: name,
      collectionType: type,
    } as unknown as CollectionEntry);
  }

  function ops(): RecipeOps {
    const registry = {
      list: () => entries,
      get: (name: string) => entries.find((entry) => entry.collectionName === name) ?? null,
      findByName: (name: string) => entries.find((entry) => entry.name === name) ?? null,
      findByPath: (path: string) => entries.find((entry) => entry.path === path && !entry.parent) ?? null,
    };
    return new RecipeOps({
      qdrant: {
        search: async (collection: string) =>
          (points[collection] ?? []).map(({ relativePath, score, recipe }) => ({
            id: relativePath,
            score,
            payload: { relativePath, recipe },
          })),
        async *scrollPayloadPages(collection: string) {
          yield (points[collection] ?? []).map(({ relativePath, recipe }) => ({
            id: relativePath,
            payload: { relativePath, recipe },
          }));
          yield [{ id: "marker", payload: {} }];
        },
      },
      registry,
      declarationsOf: () => declarations,
      indexExists: async (name) => name in points,
      embeddings: { forCollection },
      statsCache: {
        load: (name) => {
          const calibration = calibrations[name];
          const whenVectors =
            linesByPath[name] ??
            Object.fromEntries(
              (points[name] ?? []).map(({ relativePath, score }) => [relativePath, [lineScoring(score)]]),
            );
          return calibration ? ({ recipes: { calibration, whenVectors, areaTags: [] } } as never) : null;
        },
      },
    });
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "find-recipe-")));
    entries = [{ collectionName: "code_p", name: "p", path: root } as unknown as CollectionEntry];
    declarations = [];
    points = { code_p__recipes: [] };
    calibrations = { code_p__recipes: CALIBRATION };
    linesByPath = {};
    identities = {};
    embed.mockReset().mockImplementation(async () => ({ embedding: [1, 0], dimensions: 2 }));
    embedBatch.mockClear();
    ensureMatch.mockClear();
    forCollection.mockReset().mockImplementation(async (name: string) => ({
      embeddings: { embed, embedBatch },
      modelGuard: { ensureMatch },
      identityKey: identities[name] ?? "granite",
    }));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const writeRecipe = (dir: string, relativePath: string, body: string): void => {
    mkdirSync(join(dir, relativePath, ".."), { recursive: true });
    writeFileSync(join(dir, relativePath), `---\nwhat: x\n---\n${body}\n`);
  };

  it("refuses a request with neither intent nor tag, and one with an unusable limit", async () => {
    await expect(ops().findRecipe({ project: "p" })).rejects.toMatchObject({ code: "INPUT_INVALID_PARAMETER" });
    await expect(ops().findRecipe({ project: "p", intent: "  " })).rejects.toMatchObject({
      code: "INPUT_INVALID_PARAMETER",
    });
    await expect(ops().findRecipe({ project: "p", intent: "x", limit: 0 })).rejects.toMatchObject({
      code: "INPUT_INVALID_PARAMETER",
    });
  });

  it("delivers a single confident recipe with its body, alone", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [stored("recipes/retry.md", 0.9, { tags: ["retry"] }), stored("recipes/http.md", 0.7)];
    writeRecipe(root, "recipes/retry.md", "# Retrying");

    expect(await ops().findRecipe({ project: "p", intent: "retry a call" })).toEqual({
      match: "confident",
      recipes: [
        {
          relativePath: "recipes/retry.md",
          collection: "recipes",
          what: "rule of recipes/retry.md",
          tags: ["retry"],
          paths: ["**"],
          body: "# Retrying",
        },
      ],
    });
  });

  it("omits the body when the file is missing, and with several confident recipes even at limit 1", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [stored("recipes/a.md", 0.9)];
    const missing = await ops().findRecipe({ project: "p", intent: "x" });
    expect(missing.match).toBe("confident");
    expect(missing.recipes[0]).not.toHaveProperty("body");

    declare("team", "recipes");
    points.code_p__team = [stored("recipes/b.md", 0.85)];
    calibrations.code_p__team = CALIBRATION;
    writeRecipe(root, "recipes/a.md", "# A");
    const several = await ops().findRecipe({ project: "p", intent: "x", limit: 1 });
    expect(several.recipes.map(({ relativePath }) => relativePath)).toEqual(["recipes/a.md"]);
    expect(several.recipes[0]).not.toHaveProperty("body");
  });

  it("without a path offers at most 3 possible recipes by default", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [0.75, 0.74, 0.73, 0.72].map((score, i) => stored(`r/${i + 1}.md`, score));

    const answer = await ops().findRecipe({ project: "p", intent: "x" });

    expect(answer.recipes.map(({ relativePath }) => relativePath)).toEqual(["r/1.md", "r/2.md", "r/3.md"]);
  });

  it("with a path lists the rules of its area, best first, whatever their score, with the area's tags", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [
      stored("r/1.md", 0.75, { tags: ["http"] }),
      stored("r/2.md", 0.74, { tags: ["retry", "http"] }),
      stored("r/3.md", 0.73),
      stored("r/4.md", 0.72),
      stored("r/cli.md", 0.1, { tags: ["cli"], paths: ["src/cli/**"] }),
    ];

    const answer = await ops().findRecipe({ project: "p", intent: "x", relativePath: "src/core/a.ts" });

    expect(answer.match).toBe("possible");
    expect(answer.recipes.map(({ relativePath }) => relativePath)).toEqual(["r/1.md", "r/2.md", "r/3.md", "r/4.md"]);
    expect(answer.tags).toEqual(["http", "retry"]);
    expect(answer).not.toHaveProperty("calibrated");
  });

  it("filters by area for a file and a directory, and names outOfArea only when the area holds no rule", async () => {
    declare("recipes", "recipes");
    const adapters = { paths: ["src/adapters/**"] };
    points.code_p__recipes = [stored("r/adapters.md", 0.9, adapters), stored("r/weak.md", 0.2)];
    const find = async (relativePath: string) => ops().findRecipe({ project: "p", intent: "x", relativePath });

    expect((await find("src/adapters/http")).match).toBe("confident");
    expect(await find("src/cli/a.ts")).toMatchObject({ match: "possible", recipes: [{ relativePath: "r/weak.md" }] });

    points.code_p__recipes = [stored("r/adapters.md", 0.3, adapters)];
    expect(await find("src/cli/a.ts")).toMatchObject({ match: "none", recipes: [], reason: "outOfArea" });
    points.code_p__recipes = [];
    expect(await find("src/cli/a.ts")).toMatchObject({ match: "none", recipes: [], reason: "belowThreshold" });
  });

  describe("a file named relative to the folder in `path`", () => {
    const listed = async (path: string, relativePath: string): Promise<string[]> => {
      const { recipes } = await ops().findRecipe({ project: "p", path, relativePath, intent: "x" });
      return recipes.map((recipe) => recipe.relativePath);
    };
    beforeEach(() => {
      declare("recipes", "recipes");
      points.code_p__recipes = [
        stored("handler.md", 0.9, { paths: ["src/orders/handlers/**"] }),
        stored("web.md", 0.9, { paths: ["web/**"] }),
      ];
      mkdirSync(join(root, ".git")); // a folder of the tree is told by its checkout
      mkdirSync(join(root, "src/orders/handlers"), { recursive: true });
      mkdirSync(join(root, "web"));
      writeFileSync(join(root, "src/orders/handlers/cancel.ts"), "");
    });

    it("gets the rules of its real place, whether it exists or is about to", async () => {
      const folder = join(root, "src/orders/handlers");
      expect(await listed(folder, "cancel.ts")).toEqual(["handler.md"]);
      expect(await listed(folder, "refund.ts")).toEqual(["handler.md"]);
      expect(await listed(join(root, "src"), "orders/handlers/cancel.ts")).toEqual(["handler.md"]);
    });

    it("keeps a path written from the root of the tree", async () => {
      const folder = join(root, "src/orders/handlers");
      expect(await listed(folder, "src/orders/handlers/cancel.ts")).toEqual(["handler.md"]);
      expect(await listed(folder, "src/orders/handlers/refund.ts")).toEqual(["handler.md"]);
      expect(await listed(folder, "web/index.ts")).toEqual(["web.md"]);
      expect(await listed(root, "web/index.ts")).toEqual(["web.md"]);
    });
  });

  it("with a path lists every rule of the area as one line, or as many as limit says", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = Array.from({ length: 40 }, (_, i) => stored(`r/${i}.md`, 0.5 - i / 100, { tags: ["t"] }));
    const find = async (limit?: number) => ops().findRecipe({ project: "p", intent: "x", relativePath: "a.ts", limit });

    const { match, recipes } = await find();
    expect([match, recipes.length]).toEqual(["possible", 40]);
    expect(recipes[0]).toEqual({
      relativePath: "r/0.md",
      collection: "recipes",
      what: "rule of r/0.md",
      when: ["w"],
    });
    expect((await find(2)).recipes).toHaveLength(2);
    expect((await find(12)).recipes).toHaveLength(12);
  });

  describe("rules of the component itself, asked for by the folders of the path", () => {
    /** `count` rules near the intent, then one with every line on the circumstance's axis. */
    function crowdedArea(count: number, wide: Partial<RecipePayload> = {}): void {
      declare("recipes", "recipes");
      const near = Array.from({ length: count }, (_, i) => stored(`r/${i}.md`, 0.5 - i / 100));
      points.code_p__recipes = [
        ...near,
        stored("r/wide.md", 0, { when: ["a service is created", "a service is renamed"], ...wide }),
      ];
    }
    const find = async (request: { relativePath?: string; limit?: number; tag?: string } = {}) =>
      ops().findRecipe({ project: "p", intent: "x", relativePath: "app/services/refund.rb", ...request });
    const pathsOf = ({ recipes }: { recipes: { relativePath: string }[] }) => recipes.map((r) => r.relativePath);

    it("adds one the intent does not reach behind the list, with all of its when lines", async () => {
      crowdedArea(45);

      const answer = await find();

      expect(pathsOf(answer).slice(0, 28)).toEqual(Array.from({ length: 28 }, (_, i) => `r/${i}.md`));
      expect(answer.recipes[28]).toMatchObject({
        relativePath: "r/wide.md",
        when: ["a service is created", "a service is renamed"],
      });
      expect(embedBatch).toHaveBeenCalledExactlyOnceWith(["a new app", "a new service"], expect.anything());
    });

    it("asks with folders of the tree only, whatever way the path is written", async () => {
      crowdedArea(25);

      await find({ relativePath: join(root, "app/jobs/a.rb") });
      expect(embedBatch).toHaveBeenLastCalledWith(["a new app", "a new job"], expect.anything());

      embedBatch.mockClear();
      await find({ relativePath: "../elsewhere/a.rb" });
      expect(embedBatch).not.toHaveBeenCalled();
    });

    it("cuts a crowded area to 40, 12 of them the component's, and never lists a rule twice", async () => {
      crowdedArea(40);
      const paths = pathsOf(await find());

      expect(new Set(paths).size).toBe(paths.length);
      expect(paths.length).toBe(40);

      points.code_p__recipes = points.code_p__recipes.slice(-3);
      expect(pathsOf(await find())).toHaveLength(3);
    });

    it("keeps to the area, the kind of change and the tag", async () => {
      crowdedArea(25, { paths: ["app/jobs/**"] });
      expect(pathsOf(await find())).not.toContain("r/wide.md");

      crowdedArea(25, { mode: "edit" });
      expect(pathsOf(await find())).not.toContain("r/wide.md");

      crowdedArea(25);
      expect(pathsOf(await find({ tag: "money" }))).toEqual([]);
    });

    it("adds nothing to an explicit limit or to a request without a path, and embeds nothing for them", async () => {
      crowdedArea(25);

      expect((await find({ limit: 10 })).recipes).toHaveLength(10);
      await find({ relativePath: undefined });

      expect(embedBatch).not.toHaveBeenCalled();
    });

    it("takes its share from each recipes collection, and embeds once per model identity", async () => {
      crowdedArea(25);
      declare("team", "recipes");
      calibrations.code_p__team = CALIBRATION;
      points.code_p__team = [stored("t/wide.md", 0)];

      expect(pathsOf(await find())).toEqual(expect.arrayContaining(["r/wide.md", "t/wide.md"]));
      expect(embedBatch).toHaveBeenCalledTimes(1);
    });
  });

  it("with a path puts a confident recipe first, with its body, and the other rules behind it", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [stored("r/weak.md", 0.2), stored("r/best.md", 0.9), stored("r/next.md", 0.7)];
    writeRecipe(root, "r/best.md", "# Best");

    const answer = await ops().findRecipe({ project: "p", intent: "x", relativePath: "src/a.ts" });

    expect(answer.match).toBe("confident");
    expect(answer.recipes.map(({ relativePath, body }) => [relativePath, body])).toEqual([
      ["r/best.md", "# Best"],
      ["r/next.md", undefined],
      ["r/weak.md", undefined],
    ]);
    expect(answer).not.toHaveProperty("tags");
  });

  it("with a path lists several collections by zone, never by raw score", async () => {
    declare("recipes", "recipes");
    declare("team", "recipes");
    calibrations.code_p__team = { possible: 0.2, confident: 0.4, margin: 0, recipeCount: 10 };
    points = {
      code_p__recipes: [stored("r/below.md", 0.55), stored("r/possible.md", 0.62)],
      code_p__team: [stored("t/confident.md", 0.41), stored("t/below.md", 0.1)],
    };

    const { recipes } = await ops().findRecipe({ project: "p", intent: "x", relativePath: "src/a.ts" });

    expect(recipes.map(({ relativePath }) => relativePath)).toEqual([
      "t/confident.md",
      "r/possible.md",
      "r/below.md",
      "t/below.md",
    ]);
  });

  describe("mode", () => {
    const listed = (answer: { recipes: { relativePath: string }[] }) =>
      answer.recipes.map(({ relativePath }) => relativePath);

    beforeEach(() => {
      declare("recipes", "recipes");
      points.code_p__recipes = [
        stored("r/create.md", 0.75, { mode: "create", tags: ["t"] }),
        stored("r/edit.md", 0.74, { mode: "edit", tags: ["t"] }),
        stored("r/any.md", 0.73, { tags: ["t"] }),
      ];
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "src/old.ts"), "x");
    });

    it("takes it from the named file: absent from the tree = create, present = edit", async () => {
      const find = async (relativePath: string) => ops().findRecipe({ project: "p", intent: "x", relativePath });

      const created = await find("src/new.ts");
      expect(listed(created)).toEqual(["r/create.md", "r/any.md"]);
      expect(created.appliedMode).toBe("create");
      const edited = await find("./src/old.ts");
      expect(listed(edited)).toEqual(["r/edit.md", "r/any.md"]);
      expect(edited.appliedMode).toBe("edit");
    });

    it("keeps every rule when the kind of change is unknown: a directory or no path", async () => {
      const find = async (relativePath?: string) =>
        ops().findRecipe({ project: "p", intent: "x", relativePath, limit: 10 });

      for (const path of ["src", "src/fresh", "src/fresh/", undefined]) {
        const answer = await find(path);
        expect(listed(answer)).toHaveLength(3);
        expect(answer).not.toHaveProperty("appliedMode");
      }
    });

    it("a given mode wins over the file, and narrows a request without a path and a tag listing", async () => {
      const given = await ops().findRecipe({ project: "p", intent: "x", relativePath: "src/old.ts", mode: "create" });
      expect(listed(given)).toEqual(["r/create.md", "r/any.md"]);
      expect(listed(await ops().findRecipe({ project: "p", intent: "x", mode: "edit" }))).toEqual([
        "r/edit.md",
        "r/any.md",
      ]);
      const tagged = await ops().findRecipe({ project: "p", tag: "t", mode: "edit" });
      expect(listed(tagged)).toEqual(["r/edit.md", "r/any.md"]);
      expect(tagged.appliedMode).toBe("edit");
    });

    it("names the mode only when it withheld a rule of the area", async () => {
      points.code_p__recipes = [
        stored("r/any.md", 0.73),
        stored("r/elsewhere.md", 0.7, { mode: "edit", paths: ["lib/**"] }),
      ];
      const answer = await ops().findRecipe({ project: "p", intent: "x", relativePath: "src/new.ts" });
      expect(answer).not.toHaveProperty("appliedMode");
    });

    it("tells an area whose rules are all for the other mode from an area without rules", async () => {
      points.code_p__recipes = [stored("r/edit.md", 0.74, { mode: "edit", paths: ["src/**"], tags: ["t"] })];
      const find = async (relativePath: string) => ops().findRecipe({ project: "p", intent: "x", relativePath });

      expect(await find("src/new.ts")).toEqual({
        match: "none",
        recipes: [],
        reason: "otherMode",
        appliedMode: "create",
        tags: [],
      });
      expect(await find("lib/new.ts")).toMatchObject({ match: "none", reason: "outOfArea" });
    });
  });

  describe("review", () => {
    const CONDITION = ["the diff adds a remote call"];
    const reviewed = (relativePath: string, recipe: Partial<RecipePayload> = {}) =>
      stored(relativePath, 0.9, { whenOnReview: CONDITION, ...recipe });
    const review = async (request: Partial<Parameters<RecipeOps["findRecipe"]>[0]> = {}) =>
      ops().findRecipe({ project: "p", mode: "review", relativePath: "src/a.ts", ...request });

    beforeEach(() => {
      declare("recipes", "recipes");
    });

    it("lists every recipe with a condition that covers a file, the narrowest area first, without a cut", async () => {
      points.code_p__recipes = [
        reviewed("r/all.md", { mode: "create", when: [] }),
        reviewed("r/src.md", { paths: ["src/**"] }),
        reviewed("r/web.md", { paths: ["web/**"] }),
        stored("r/coding.md", 0.9),
      ];

      expect(await review({ relativePath: ["src/a.ts", "docs/b.md"] })).toEqual({
        match: "possible",
        recipes: [
          {
            relativePath: "r/src.md",
            collection: "recipes",
            whenOnReview: CONDITION,
            fileCount: 1,
            files: ["src/a.ts"],
          },
          {
            relativePath: "r/all.md",
            collection: "recipes",
            whenOnReview: CONDITION,
            fileCount: 2,
            files: ["src/a.ts", "docs/b.md"],
            mode: "create",
          },
        ],
        withoutReviewCondition: 1,
      });

      points.code_p__recipes = Array.from({ length: 60 }, (_, i) => reviewed(`r/${i}.md`));
      expect((await review()).recipes).toHaveLength(60);
      expect((await review({ limit: 2 })).recipes).toHaveLength(2);
    });

    it("counts the files of a wide recipe instead of naming them", async () => {
      points.code_p__recipes = [reviewed("r/all.md")];
      const [rule] = (await review({ relativePath: ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"] })).recipes;
      expect(rule).toEqual({
        relativePath: "r/all.md",
        collection: "recipes",
        whenOnReview: CONDITION,
        fileCount: 4,
      });
    });

    it("judges no file by the tree: one it lacks and one it holds get the same rules", async () => {
      points.code_p__recipes = [reviewed("r/new.md", { mode: "create" }), reviewed("r/old.md", { mode: "edit" })];
      mkdirSync(join(root, "src"));
      writeFileSync(join(root, "src/a.ts"), "");

      const { recipes } = await review({ relativePath: ["src/a.ts", "src/of/an/external/mr.ts"] });

      expect(recipes.map(({ files }) => files)).toEqual([
        ["src/a.ts", "src/of/an/external/mr.ts"],
        ["src/a.ts", "src/of/an/external/mr.ts"],
      ]);
    });

    it("reads a path from outside the root and an absolute one as the other modes do, each file once", async () => {
      points.code_p__recipes = [reviewed("r/src.md", { paths: ["src/**"] })];
      const { recipes } = await review({ relativePath: ["src/a.ts", "./src/a.ts", join(root, "src/a.ts")] });
      expect(recipes.map(({ files }) => files)).toEqual([["src/a.ts"]]);
    });

    it("narrows by tag, the count included", async () => {
      points.code_p__recipes = [
        reviewed("r/http.md", { tags: ["http"] }),
        reviewed("r/sql.md", { tags: ["sql"] }),
        stored("r/no-condition.md", 0.9, { tags: ["sql"] }),
      ];
      const answer = await review({ tag: "HTTP" });
      expect(answer.recipes.map(({ relativePath }) => relativePath)).toEqual(["r/http.md"]);
      expect(answer.withoutReviewCondition).toBe(0);
    });

    it("says how many covering recipes have no condition, never that there is nothing to check", async () => {
      points.code_p__recipes = [stored("r/a.md", 0.9), stored("r/b.md", 0.9)];
      expect(await review()).toEqual({
        match: "none",
        recipes: [],
        reason: "noReviewCondition",
        withoutReviewCondition: 2,
      });
      points.code_p__recipes = [reviewed("r/web.md", { paths: ["web/**"] })];
      expect(await review()).toMatchObject({ match: "none", reason: "outOfArea", withoutReviewCondition: 0 });
      declarations = [];
      expect(await review()).toMatchObject({ match: "none", reason: "noRecipeCollections" });
    });

    it("embeds nothing, also with an intent, so it answers while the provider is down", async () => {
      points.code_p__recipes = [reviewed("r/a.md")];
      forCollection.mockRejectedValue(new Error("down"));
      expect((await review({ intent: "add a remote call" })).match).toBe("possible");
      expect(embed).not.toHaveBeenCalled();
    });

    it.each([
      ["no relativePath", { mode: "review" as const }, /relativePath/],
      ["an empty list", { mode: "review" as const, relativePath: [] }, /relativePath/],
      ["an unusable limit", { mode: "review" as const, relativePath: "src/a.ts", limit: 0 }, /limit/],
      ["a list outside review", { intent: "x", relativePath: ["src/a.ts"] }, /relativePath/],
      ["a list in edit mode", { intent: "x", mode: "edit" as const, relativePath: ["src/a.ts"] }, /relativePath/],
    ])("refuses %s", async (_case, request, message) => {
      await expect(ops().findRecipe({ project: "p", ...request })).rejects.toMatchObject({
        code: "INPUT_INVALID_PARAMETER",
        message: expect.stringMatching(message),
      });
    });

    it("a review-only recipe answers no lookup before coding: intent, area list or tag", async () => {
      const reviewOnly = reviewed("r/review.md", { when: [], tags: ["http"] });
      points.code_p__recipes = [reviewOnly, stored("r/coding.md", 0.7, { tags: ["sql"] })];
      const pathsOf = async (request: Partial<Parameters<RecipeOps["findRecipe"]>[0]>) =>
        (await ops().findRecipe({ project: "p", ...request })).recipes.map(({ relativePath }) => relativePath);

      expect(await pathsOf({ intent: "x" })).toEqual(["r/coding.md"]);
      expect(await pathsOf({ intent: "x", relativePath: "src/a.ts" })).toEqual(["r/coding.md"]);
      expect(await pathsOf({ tag: "http" })).toEqual([]);
      expect((await ops().findRecipe({ project: "p", tag: "http" })).tags).toEqual(["sql"]);
      expect(await pathsOf({ mode: "review", relativePath: "src/a.ts" })).toEqual(["r/review.md"]);
    });
  });

  it("a near-equal rival outside the area keeps the answer possible", async () => {
    declare("recipes", "recipes");
    calibrations.code_p__recipes = { ...CALIBRATION, margin: 0.1 };
    points.code_p__recipes = [stored("r/core.md", 0.9), stored("r/cli.md", 0.88, { paths: ["src/cli/**"] })];
    const find = async () => ops().findRecipe({ project: "p", intent: "x", relativePath: "src/core/a.ts" });

    expect(await find()).toMatchObject({ match: "possible", recipes: [{ relativePath: "r/core.md" }] });
    points.code_p__recipes[1].score = 0.75;
    expect(await find()).toMatchObject({ match: "confident", recipes: [{ relativePath: "r/core.md" }] });
  });

  it("a stronger rival without the tag keeps the answer possible", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [stored("r/a.md", 0.95), stored("r/b.md", 0.9, { tags: ["retry"] })];

    expect(await ops().findRecipe({ project: "p", intent: "x", tag: "retry" })).toMatchObject({
      match: "possible",
      recipes: [{ relativePath: "r/b.md" }],
    });
  });

  it("scores a recipe by its document and by the best of its own when lines", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [stored("r/a.md", 0.7), stored("r/b.md", 0.72)];
    linesByPath.code_p__recipes = { "r/a.md": [lineScoring(0), lineScoring(1)], "r/b.md": [lineScoring(0.5)] };

    // a: (0.7 + 1) / 2 = 0.85; b: (0.72 + 0.5) / 2 = 0.61
    expect(await ops().findRecipe({ project: "p", intent: "x" })).toMatchObject({
      match: "confident",
      recipes: [{ relativePath: "r/a.md" }],
    });
  });

  it("offers a recipe indexed after the thresholds as possible at best", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [stored("r/new.md", 0.95), stored("r/a.md", 0.5)];
    linesByPath.code_p__recipes = { "r/a.md": [lineScoring(0.5)] };

    const answer = await ops().findRecipe({ project: "p", intent: "x" });
    expect(answer).toMatchObject({ match: "possible", recipes: [{ relativePath: "r/new.md" }] });
    expect(answer).not.toHaveProperty("calibrated");
  });

  it("reads thresholds persisted without margin as none", async () => {
    declare("recipes", "recipes");
    calibrations.code_p__recipes = { possible: 0.6, confident: 0.8, recipeCount: 10 } as RecipeCalibration;
    points.code_p__recipes = [stored("r/a.md", 0.99)];

    expect(await ops().findRecipe({ project: "p", intent: "x" })).toMatchObject({
      match: "possible",
      calibrated: false,
    });
  });

  it("an uncalibrated collection answers possible at best and says so", async () => {
    declare("recipes", "recipes");
    calibrations = {};
    points.code_p__recipes = [stored("r/a.md", 0.99)];

    expect(await ops().findRecipe({ project: "p", intent: "x" })).toMatchObject({
      match: "possible",
      calibrated: false,
    });
  });

  it("searches every recipes collection, each by its own thresholds, embedding once per model identity", async () => {
    declare("recipes", "recipes");
    declare("team", "recipes");
    declare("other-model", "recipes");
    declare("guides", "docs");
    identities["code_p__other-model"] = "other";
    calibrations.code_p__team = { possible: 0.2, confident: 0.4, margin: 0, recipeCount: 10 };
    calibrations["code_p__other-model"] = CALIBRATION;
    points = {
      code_p__recipes: [stored("r/high-raw.md", 0.79)],
      code_p__team: [stored("t/confident.md", 0.41)],
      "code_p__other-model": [],
    };

    const answer = await ops().findRecipe({ project: "p", intent: "x" });

    expect(answer.recipes.map(({ relativePath, collection }) => [relativePath, collection])).toEqual([
      ["t/confident.md", "team"],
    ]);
    expect(embed).toHaveBeenCalledTimes(2);
    expect(forCollection).not.toHaveBeenCalledWith("code_p__guides", expect.anything());
  });

  it("embeds the intent on the provider's query side, with its query prefix", async () => {
    declare("recipes", "recipes");
    const embeddings = withTextPrefixes({ embed } as unknown as EmbeddingProvider, {
      query: "query: ",
      document: "passage: ",
    });
    forCollection.mockResolvedValue({ embeddings, modelGuard: { ensureMatch } });

    await ops().findRecipe({ project: "p", intent: "retry a call" });

    expect(embed.mock.calls.map(([text]) => text)).toEqual(["query: retry a call"]);
  });

  it("a tag request lists recipes with no embedding, so it answers while the provider is down", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [
      stored("r/wide.md", 0, { tags: ["rate_limit"] }),
      stored("r/narrow.md", 0, { tags: ["rate_limit"], paths: ["src/core/**"] }),
      stored("r/other.md", 0, { tags: ["cli"] }),
    ];
    forCollection.mockRejectedValue(new Error("provider down"));

    const answer = await ops().findRecipe({ project: "p", tag: "Rate Limit", relativePath: "src/core/a.ts" });

    expect(answer.match).toBe("possible");
    expect(answer.recipes.map(({ relativePath }) => relativePath)).toEqual(["r/narrow.md", "r/wide.md"]);
    expect(embed).not.toHaveBeenCalled();
    expect(await ops().findRecipe({ project: "p", tag: "absent" })).toMatchObject({
      match: "none",
      reason: "belowThreshold",
      tags: ["rate_limit", "cli"],
    });
  });

  it("intent and tag together search within the tag", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [stored("r/a.md", 0.9), stored("r/b.md", 0.7, { tags: ["retry"] })];

    const answer = await ops().findRecipe({ project: "p", intent: "x", tag: "retry" });

    expect(answer).toMatchObject({ match: "possible", recipes: [{ relativePath: "r/b.md" }] });
  });

  it("propagates the provider's own error for an intent", async () => {
    declare("recipes", "recipes");
    const outage = new Error("unavailable");
    embed.mockRejectedValue(outage);
    await expect(ops().findRecipe({ project: "p", intent: "x" })).rejects.toBe(outage);
  });

  it("answers noRecipeCollections when the project has none", async () => {
    declare("guides", "docs");
    expect(await ops().findRecipe({ project: "p", intent: "x" })).toEqual({
      match: "none",
      recipes: [],
      reason: "noRecipeCollections",
    });
  });

  it("refuses a declared but unindexed collection, naming it", async () => {
    declare("rules", "recipes", false);
    const refusal = { code: "EXPLORE_COLLECTION_NOT_FOUND", message: expect.stringContaining('"rules"') };
    await expect(ops().findRecipe({ project: "p", intent: "x" })).rejects.toMatchObject(refusal);
    await expect(ops().findRecipe({ project: "p", tag: "x", collection: "rules" })).rejects.toMatchObject(refusal);

    // Registered, its index gone.
    declarations = [];
    declare("rules", "recipes");
    await expect(ops().findRecipe({ project: "p", intent: "x" })).rejects.toMatchObject(refusal);
  });

  it("reads the named collections only; another type, * and an unknown name are typed errors", async () => {
    declare("recipes", "recipes");
    declare("team", "recipes");
    declare("guides", "docs");
    points.code_p__team = [stored("t/a.md", 0.9)];
    calibrations.code_p__team = CALIBRATION;
    const find = async (collection: string | string[]) => ops().findRecipe({ project: "p", intent: "x", collection });

    expect((await find("team")).recipes[0].collection).toBe("team");
    expect((await find(["recipes", "team"])).match).toBe("confident");
    await expect(find("guides")).rejects.toMatchObject({
      code: "INPUT_INVALID_PARAMETER",
      message: expect.stringContaining("guides"),
    });
    await expect(find("main")).rejects.toMatchObject({ code: "INPUT_INVALID_PARAMETER" });
    await expect(find("*")).rejects.toMatchObject({ code: "INPUT_INVALID_PARAMETER" });
    await expect(find("nope")).rejects.toMatchObject({ code: "INPUT_UNKNOWN_SUB_COLLECTION" });
  });

  it("falls back to the registered recipes children when collections.yml is unreadable, and skips an orphan otherwise", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [stored("r/a.md", 0.9)];
    declarations = undefined;
    expect((await ops().findRecipe({ project: "p", intent: "x" })).match).toBe("confident");
    declarations = [];
    expect((await ops().findRecipe({ project: "p", intent: "x" })).reason).toBe("noRecipeCollections");
  });

  it("reads by path alone and by a raw collection name; an unregistered project or path is refused", async () => {
    declare("recipes", "recipes");
    points.code_p__recipes = [stored("r/a.md", 0.9)];

    expect((await ops().findRecipe({ path: root, intent: "x" })).match).toBe("confident");
    expect((await ops().findRecipe({ collection: "code_p__recipes", intent: "x" })).match).toBe("confident");
    await expect(ops().findRecipe({ project: "q", intent: "x" })).rejects.toMatchObject({
      code: "INPUT_PROJECT_NOT_REGISTERED",
    });
    await expect(ops().findRecipe({ intent: "x" })).rejects.toMatchObject({ code: "INPUT_COLLECTION_NOT_PROVIDED" });
    const stranger = realpathSync(mkdtempSync(join(tmpdir(), "find-recipe-stranger-")));
    await expect(ops().findRecipe({ path: stranger, intent: "x" })).rejects.toMatchObject({
      code: "EXPLORE_COLLECTION_NOT_FOUND",
    });
    rmSync(stranger, { recursive: true, force: true });
  });
});
