/**
 * The recipe tag line of a find_symbol answer (bd tea-rags-mcp-hyp8y.1.9):
 * `recipes: { tags, tool }` built from the `areaTags` the index run stored in
 * the recipes collections' stats files — no Qdrant, no embedding call.
 */
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createGitWorkingTreeFixture,
  type GitWorkingTreeFixture,
} from "../../../__helpers__/git-working-tree-fixture.js";
import { StatsCache } from "../../../../../src/core/adapters/filesystem/stats-cache.js";
import { ExploreFacade, type ExploreFacadeDeps } from "../../../../../src/core/api/internal/facades/explore-facade.js";
import { ExploreOps } from "../../../../../src/core/api/internal/ops/explore-ops.js";
import type { ExploreResponse } from "../../../../../src/core/api/public/dto/index.js";
import type { RecipeAreaTags } from "../../../../../src/core/contracts/types/recipe.js";
import type { CollectionEntry, RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";

type EntryFields = Partial<CollectionEntry> & Pick<CollectionEntry, "collectionName" | "path">;
type FacadeRequest = Parameters<ExploreFacade["findSymbol"]>[0];

function registryOf(entries: readonly EntryFields[]): RegistryLookup {
  const all = entries.map((fields) => ({ name: null, ...fields })) as CollectionEntry[];
  return {
    findByName: (name) => all.find((entry) => entry.name === name) ?? null,
    findByPath: (path) => all.find((entry) => entry.path === path && entry.parent === undefined) ?? null,
    list: () => all,
    get: (collectionName) => all.find((entry) => entry.collectionName === collectionName) ?? null,
  };
}

/** A project with a docs and a recipes sub-collection. */
const familyAt = (path: string): EntryFields[] => [
  { name: "pix", collectionName: "code_pix", path },
  { collectionName: "code_pix__docs", path, parent: "code_pix", childName: "docs", collectionType: "docs" },
  { collectionName: "code_pix__rules", path, parent: "code_pix", childName: "rules", collectionType: "recipes" },
];
const PIX = familyAt("/repo/pix");
const API: EntryFields[] = [
  { name: "api", collectionName: "code_api", path: "/repo/api" },
  {
    collectionName: "code_api__rules",
    path: "/repo/api",
    parent: "code_api",
    childName: "rules",
    collectionType: "recipes",
  },
];
const PLAIN: EntryFields = { name: "plain", collectionName: "code_plain", path: "/repo/plain" };

const collectionRoute = (collectionName: string) => {
  if (collectionName === "code_pix__docs") return (relPath: string) => relPath.startsWith("docs/");
  if (collectionName === "code_pix__rules") return (relPath: string) => relPath.startsWith("rules/");
  return undefined;
};

/** A client whose every member throws when read: touching it fails the read. */
const untouchable = (what: string) =>
  new Proxy(
    {},
    {
      get: (_target, member) => {
        throw new Error(`${what}.${String(member)} was reached`);
      },
    },
  ) as never;

const fileRow = (relativePath: string): ExploreResponse["results"][number] => ({
  id: relativePath,
  score: 1,
  payload: { relativePath },
});
const line = (...tags: string[]) => ({ tags, tool: "find_recipe" });

describe("find_symbol recipe tag line", () => {
  let snapshots: string;
  let statsCache: StatsCache;
  let fixture: GitWorkingTreeFixture | undefined;

  beforeEach(() => {
    snapshots = mkdtempSync(join(tmpdir(), "recipe-tag-line-"));
    statsCache = new StatsCache(snapshots);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(snapshots, { recursive: true, force: true });
    fixture?.cleanup();
    fixture = undefined;
  });

  function saveAreaTags(collectionName: string, areaTags: RecipeAreaTags[]): void {
    statsCache.save(collectionName, {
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
      recipes: { areaTags },
    });
  }

  function facade(entries: readonly EntryFields[] = PIX, deps: Partial<ExploreFacadeDeps> = {}): ExploreFacade {
    return new ExploreFacade({
      qdrant: untouchable("qdrant"),
      embeddings: untouchable("embeddings"),
      reranker: { getDescriptors: () => [], getPresetNames: () => [] } as never,
      registry: { getAllFilters: () => [], getEssentialPayloadKeys: () => [] } as never,
      collectionRegistry: registryOf(entries),
      collectionRoute,
      statsCache,
      ...deps,
    });
  }

  /** Answers each single-collection read: main under `main`, a child by the name the request carries. */
  function answering(byCollection: Record<string, ExploreResponse>): void {
    vi.spyOn(ExploreOps.prototype, "findSymbol").mockImplementation(async (request) => {
      const { collection } = request;
      return (
        byCollection[collection === undefined || collection === "code_pix" ? "main" : collection] ?? {
          results: [],
          empty: { reason: "unknownPath", message: "none" },
        }
      );
    });
  }

  const tagsOf = async (request: FacadeRequest, reader: ExploreFacade = facade()) =>
    (await reader.findSymbol(request)).recipes?.tags;

  describe("tags", () => {
    it("carries the tags of the covering and the project-wide recipes, without the others", async () => {
      saveAreaTags("code_pix__rules", [
        { paths: ["src/net/**"], tags: ["retry"] },
        { paths: ["**"], tags: ["logging"] },
        { paths: ["src/db/**"], tags: ["migration"] },
      ]);
      answering({ main: { results: [fileRow("src/net/http.ts")] } });

      const response = await facade().findSymbol({ project: "pix", relativePath: "src/net/http.ts" });

      expect(response.recipes).toEqual(line("logging", "retry"));
    });

    it("lists each tag once, the most frequent first, ties by name", async () => {
      saveAreaTags("code_pix__rules", [
        { paths: ["**"], tags: ["zeta", "timeout"] },
        { paths: ["src/**"], tags: ["timeout", "retry"] },
        { paths: ["src/net/**"], tags: ["timeout", "zeta", "alpha"] },
      ]);
      answering({ main: { results: [fileRow("src/net/http.ts"), fileRow("src/net/tcp.ts")] } });

      expect(await tagsOf({ project: "pix", symbol: "Http" })).toEqual(["timeout", "zeta", "alpha", "retry"]);
    });

    it("counts a recipe once however many of the files it covers", async () => {
      saveAreaTags("code_pix__rules", [
        { paths: ["src/**"], tags: ["wide"] },
        { paths: ["docs/**"], tags: ["prose"] },
        { paths: ["docs/a.md"], tags: ["prose"] },
      ]);
      answering({
        main: { results: [fileRow("src/a.ts"), fileRow("src/b.ts"), fileRow("src/c.ts")] },
        code_pix__docs: { results: [fileRow("docs/a.md")] },
      });

      expect(await tagsOf({ project: "pix", symbols: ["A", "B"] })).toEqual(["prose", "wide"]);
    });

    it("keeps at most 12", async () => {
      const tags = Array.from({ length: 15 }, (_, i) => `t${String(i).padStart(2, "0")}`);
      saveAreaTags("code_pix__rules", [
        { paths: ["**"], tags },
        { paths: ["**"], tags: ["t14"] },
      ]);
      answering({ main: { results: [fileRow("src/a.ts")] } });

      expect(await tagsOf({ project: "pix", symbol: "A" })).toEqual(["t14", ...tags.slice(0, 11)]);
    });

    it("reads every recipes collection of the project", async () => {
      const entries = [...PIX, { ...PIX[2], collectionName: "code_pix__more", childName: "more" }];
      saveAreaTags("code_pix__rules", [{ paths: ["**"], tags: ["retry"] }]);
      saveAreaTags("code_pix__more", [{ paths: ["**"], tags: ["naming"] }]);
      answering({ main: { results: [fileRow("src/a.ts")] } });

      expect(await tagsOf({ project: "pix", symbol: "A" }, facade(entries))).toEqual(["naming", "retry"]);
    });

    it("skips a recipes collection the project no longer declares", async () => {
      saveAreaTags("code_pix__rules", [{ paths: ["**"], tags: ["retry"] }]);
      answering({ main: { results: [fileRow("src/a.ts")] } });
      const reader = facade(PIX, { declaredCollectionsOf: () => new Set(["docs"]) });

      expect(await reader.findSymbol({ project: "pix", symbol: "A" })).not.toHaveProperty("recipes");
    });
  });

  describe("answer shapes", () => {
    beforeEach(() => {
      saveAreaTags("code_pix__rules", [
        { paths: ["src/**"], tags: ["retry"] },
        { paths: ["docs/**"], tags: ["prose"] },
        { paths: ["config/**"], tags: ["env"] },
      ]);
    });

    it.each<[string, FacadeRequest]>([
      ["symbol", { project: "pix", symbol: "A" }],
      ["symbols", { project: "pix", symbols: ["A", "docs/a.md"] }],
      ["contains", { project: "pix", contains: "needle" }],
      ["a collection list", { project: "pix", symbol: "A", collection: ["main", "docs"] }],
      ["metaOnly", { project: "pix", symbol: "A", metaOnly: true }],
    ])("%s merged over the collections carries one line", async (_shape, request) => {
      answering({
        main: { results: [fileRow("src/a.ts")] },
        code_pix__docs: { results: [fileRow("docs/a.md")] },
      });

      expect((await facade().findSymbol(request)).recipes).toEqual(line("prose", "retry"));
    });

    it("a file and a document are read from the one collection owning them", async () => {
      answering({
        main: { results: [fileRow("src/a.ts")] },
        docs: { results: [fileRow("docs/a.md")] },
        code_pix__docs: { results: [fileRow("docs/a.md")] },
      });

      expect(await tagsOf({ project: "pix", relativePath: "src/a.ts" })).toEqual(["retry"]);
      expect(await tagsOf({ project: "pix", relativePath: "docs/a.md" })).toEqual(["prose"]);
      expect(await tagsOf({ project: "pix", collection: "docs", symbol: "doc:1" })).toEqual(["prose"]);
      expect(await tagsOf({ collection: "code_pix", symbol: "A" })).toEqual(["retry"]);
    });

    it("a directory listing carries the tags of the files it lists", async () => {
      answering({
        main: {
          results: [fileRow("src/a.ts")],
          directory: { kind: "directory", dir: "src", subdirs: [], total: 1, truncated: false },
        },
      });

      expect(await tagsOf({ project: "pix", relativePath: "src" })).toEqual(["retry"]);
    });

    it("a contains hit outside every chunk counts as a file read", async () => {
      answering({
        main: {
          results: [],
          contains: {
            totalHits: 1,
            totalMembers: 0,
            truncated: false,
            uncovered: [{ relativePath: "config/app.yml", lines: [3] }],
          },
        },
      });

      expect(await tagsOf({ project: "pix", contains: "needle" })).toEqual(["env"]);
    });

    it("projects read together each answer from their own recipes", async () => {
      saveAreaTags("code_api__rules", [
        { paths: ["lib/**"], tags: ["grpc"] },
        { paths: ["src/**"], tags: ["foreign"] },
      ]);
      vi.spyOn(ExploreOps.prototype, "findSymbol").mockImplementation(async (request) => ({
        results: [fileRow(request.collection === "code_api" ? "lib/b.ts" : "src/a.ts")],
      }));
      const projectGroups = { groupMembers: () => ["pix", "api"], groupNames: () => ["all"] };
      const reader = facade([...PIX, ...API], { projectGroups });

      expect(await tagsOf({ project: ["pix", "api"], symbol: "A" }, reader)).toEqual(["grpc", "retry"]);
      expect(await tagsOf({ group: "all", symbol: "A" }, reader)).toEqual(["grpc", "retry"]);
    });
  });

  describe("no line", () => {
    it("a project without a recipes collection answers byte-identically and reads no stats", async () => {
      const answer: ExploreResponse = {
        results: [fileRow("src/a.ts")],
        workingTree: { tree: "/repo/plain" } as ExploreResponse["workingTree"],
      };
      const load = vi.spyOn(statsCache, "load");
      const lastWrittenAt = vi.spyOn(statsCache, "lastWrittenAt");
      saveAreaTags("code_pix__rules", [{ paths: ["**"], tags: ["retry"] }]);
      answering({ main: answer });

      const response = await facade([PLAIN, ...PIX]).findSymbol({ project: "plain", symbol: "A" });

      expect(JSON.stringify(response)).toBe(JSON.stringify(answer));
      expect(load).not.toHaveBeenCalled();
      expect(lastWrittenAt).not.toHaveBeenCalled();
    });

    it("no recipe covers the files read", async () => {
      saveAreaTags("code_pix__rules", [{ paths: ["src/db/**"], tags: ["migration"] }]);
      answering({ main: { results: [fileRow("src/net/http.ts")] } });

      expect(await facade().findSymbol({ project: "pix", symbol: "A" })).not.toHaveProperty("recipes");
    });

    it("the answer is empty", async () => {
      saveAreaTags("code_pix__rules", [{ paths: ["**"], tags: ["retry"] }]);
      answering({});

      expect(await facade().findSymbol({ project: "pix", relativePath: "src/nope.ts" })).not.toHaveProperty("recipes");
    });

    it.each<[string, FacadeRequest]>([
      ["by path", { project: "pix", relativePath: "rules/retry.md" }],
      ["by collection name", { project: "pix", collection: "rules", symbol: "doc:1" }],
      ["by raw collection name", { collection: "code_pix__rules", symbol: "doc:1" }],
    ])("the file read is a recipe, addressed %s", async (_how, request) => {
      saveAreaTags("code_pix__rules", [{ paths: ["**"], tags: ["retry"] }]);
      const recipe = { results: [fileRow("rules/retry.md")] };
      answering({ code_pix__rules: recipe, rules: recipe });

      const response = await facade().findSymbol(request);

      expect(response.results).toHaveLength(1);
      expect(response).not.toHaveProperty("recipes");
    });

    it("a recipe read beside a source file adds no tags of its own", async () => {
      saveAreaTags("code_pix__rules", [
        { paths: ["rules/**"], tags: ["authoring"] },
        { paths: ["src/**"], tags: ["retry"] },
      ]);
      answering({
        main: { results: [fileRow("src/a.ts")] },
        code_pix__rules: { results: [fileRow("rules/retry.md")] },
      });

      expect(await tagsOf({ project: "pix", symbols: ["A", "rules/retry.md"] })).toEqual(["retry"]);
    });

    it("semantic_search and hybrid_search answers", async () => {
      saveAreaTags("code_pix__rules", [{ paths: ["**"], tags: ["retry"] }]);
      const answer = { results: [fileRow("src/a.ts")] };
      vi.spyOn(ExploreOps.prototype, "semanticSearch").mockResolvedValue(answer);
      vi.spyOn(ExploreOps.prototype, "hybridSearch").mockResolvedValue(answer);

      expect(await facade().semanticSearch({ project: "pix", query: "q" })).toEqual(answer);
      expect(await facade().hybridSearch({ project: "pix", query: "q" })).toEqual(answer);
    });
  });

  describe("stats source", () => {
    const request: FacadeRequest = { project: "pix", symbol: "A" };

    it("parses the stats file once while it is unchanged, and again after an index run rewrote it", async () => {
      const file = join(snapshots, "code_pix__rules.stats.json");
      saveAreaTags("code_pix__rules", [{ paths: ["**"], tags: ["retry"] }]);
      utimesSync(file, 1_000, 1_000);
      answering({ main: { results: [fileRow("src/a.ts")] } });
      const load = vi.spyOn(statsCache, "load");
      const reader = facade();

      expect(await tagsOf(request, reader)).toEqual(["retry"]);
      expect(await tagsOf(request, reader)).toEqual(["retry"]);
      expect(load).toHaveBeenCalledTimes(1);

      saveAreaTags("code_pix__rules", [{ paths: ["**"], tags: ["timeout"] }]);
      utimesSync(file, 2_000, 2_000);
      expect(await tagsOf(request, reader)).toEqual(["timeout"]);
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("a collection with no stats file, a corrupt one or one without recipes leaves the read as it is", async () => {
      const answer = { results: [fileRow("src/a.ts")] };
      answering({ main: answer });
      const unrecorded = await facade().findSymbol(request);
      writeFileSync(join(snapshots, "code_pix__rules.stats.json"), "{ not json");
      const corrupt = await facade().findSymbol(request);

      expect(unrecorded).not.toHaveProperty("recipes");
      expect(corrupt).not.toHaveProperty("recipes");
      expect(corrupt.results).toHaveLength(1);
    });

    it("a failing stats read never fails the find_symbol call", async () => {
      saveAreaTags("code_pix__rules", [{ paths: ["**"], tags: ["retry"] }]);
      answering({ main: { results: [fileRow("src/a.ts")] } });
      const load = vi.spyOn(statsCache, "load").mockImplementation(() => {
        throw new Error("EIO");
      });

      const response = await facade().findSymbol(request);

      expect(load).toHaveBeenCalled();
      expect(response.results).toHaveLength(1);
      expect(response).not.toHaveProperty("recipes");
    });
  });

  it("a linked worktree matches its own relative paths against the project's recipes", async () => {
    fixture = createGitWorkingTreeFixture();
    fixture.commit(fixture.mainRoot, { "src/a.ts": "export const a = 1;\n" });
    const worktree = fixture.addWorktree("feature");
    const declarationRoots: string[] = [];
    saveAreaTags("code_pix__rules", [{ paths: ["src/new/**"], tags: ["retry"] }]);
    answering({ main: { results: [fileRow("src/new/only-here.ts")] } });
    const reader = facade(familyAt(fixture.mainRoot), {
      declaredCollectionsOf: (root) => {
        declarationRoots.push(root);
        return new Set(["docs", "rules"]);
      },
    });

    expect(await tagsOf({ project: "pix", path: worktree, symbol: "New" }, reader)).toEqual(["retry"]);
    expect(await tagsOf({ path: worktree, symbol: "New" }, reader)).toEqual(["retry"]);
    expect(await tagsOf({ path: [worktree, fixture.mainRoot], symbol: "New" }, reader)).toEqual(["retry"]);
    expect(declarationRoots).toContain(worktree);
  });
});
