/**
 * A collection of type `recipes` chunks one recipe file into one point (bd
 * tea-rags-mcp-hyp8y.1.6): in-process, and through the forked worker the
 * production pool uses — the content type goes in, the format violation comes
 * back, neither as a class instance (structured clone keeps only the message).
 */

import { afterEach, describe, expect, it } from "vitest";

import { RecipeFormatError } from "../../../../../../../src/core/domains/ingest/errors/index.js";
import { assignNavigationAndDocSymbolId } from "../../../../../../../src/core/domains/ingest/pipeline/chunker/chunk-navigation.js";
import { ChunkerPool } from "../../../../../../../src/core/domains/ingest/pipeline/chunker/infra/pool.js";
import { TreeSitterChunker } from "../../../../../../../src/core/domains/ingest/pipeline/chunker/tree-sitter.js";
import { DefaultSymbolIdComposer, LanguageFactory } from "../../../../../../../src/core/domains/language/index.js";
import type { ChunkerConfig } from "../../../../../../../src/core/types.js";

const languages = await LanguageFactory.preloaded();

const ROOT = "/repo";
const FILE = "/repo/src/http/recipes/retry.md";
const CONFIG: ChunkerConfig = { chunkSize: 500, chunkOverlap: 50, maxChunkSize: 500, projectRoot: ROOT };
const RECIPES: ChunkerConfig = { ...CONFIG, collectionContentType: "recipes" };

const RECIPE = [
  "---",
  "when:",
  "  - retry a request to a third-party API",
  "  - repeat an HTTP call that failed",
  "what: Use withRetry instead of your own loop",
  "triggers: [axios]",
  "tags: [Rate Limit]",
  "---",
  "",
  "# Retrying outbound calls",
  "",
  "## First section",
  "",
  "The body is read from the file by path and never embedded.",
  "",
  "## Second section",
  "",
  "Another paragraph that a markdown chunker would cut into its own chunk.",
  "",
].join("\n");

const EMBEDDED = [
  "retry a request to a third-party API",
  "repeat an HTTP call that failed",
  "Use withRetry instead of your own loop",
].join("\n");

const chunker = (config: ChunkerConfig): TreeSitterChunker =>
  new TreeSitterChunker(config, new DefaultSymbolIdComposer(), languages);

describe("recipes collection — TreeSitterChunker", () => {
  it("cuts one chunk holding the when lines and what, with the payload and the whole file's lines", async () => {
    const { chunks, tree } = await chunker(RECIPES).chunkWithTree(RECIPE, FILE, "markdown");

    expect(tree).toBeNull();
    expect(chunks).toHaveLength(1);
    const [chunk] = chunks;
    expect(chunk.content).toBe(EMBEDDED);
    expect([chunk.startLine, chunk.endLine]).toEqual([1, 18]);
    expect(chunk.metadata).toMatchObject({
      filePath: FILE,
      language: "markdown",
      chunkIndex: 0,
      isDocumentation: true,
      name: "retry",
      recipe: {
        when: ["retry a request to a third-party API", "repeat an HTTP call that failed"],
        what: "Use withRetry instead of your own loop",
        triggers: ["axios"],
        tags: ["rate_limit"],
        strength: "should",
        paths: ["src/http/**"],
      },
    });
  });

  it("keeps a recipe longer than the chunk size, and one far below it, as one chunk", async () => {
    const long = RECIPE.replace("retry a request to a third-party API", `retry ${"x".repeat(1200)}`);
    const short = "---\nwhen: [a]\nwhat: b\n---\n";

    const [longChunks, shortChunks] = await Promise.all(
      [long, short].map(async (source) => chunker(RECIPES).chunk(source, FILE, "markdown")),
    );

    expect(longChunks).toHaveLength(1);
    expect(longChunks[0].content.length).toBeGreaterThan(1200);
    expect(shortChunks.map((c) => c.content)).toEqual(["a\nb"]);
  });

  it("keeps the doc id of the file when the recipe's text changes", async () => {
    const idOf = async (source: string): Promise<string | undefined> => {
      const chunks = await chunker(RECIPES).chunk(source, FILE, "markdown");
      assignNavigationAndDocSymbolId(chunks, ROOT);
      expect(chunks[0].metadata.parentSymbolId).toBe("src/http/recipes/retry.md");
      return chunks[0].metadata.symbolId;
    };

    const id = await idOf(RECIPE);
    expect(id).toMatch(/^doc:[0-9a-f]{12}$/);
    expect(await idOf(RECIPE.replace("withRetry", "withBackoff").replace("# Retrying", "# Repeating"))).toBe(id);
  });

  it.each([undefined, "docs", "other"] as const)("content type %s still cuts markdown into sections", async (type) => {
    const config: ChunkerConfig = { ...CONFIG, ...(type ? { collectionContentType: type } : {}) };
    const chunks = await chunker(config).chunk(RECIPE, FILE, "markdown");

    expect(chunks.some((c) => c.content.includes("The body is read from the file by path"))).toBe(true);
    expect(chunks.every((c) => c.metadata.recipe === undefined)).toBe(true);
  });
});

describe("recipes collection — forked chunker worker", () => {
  let pool: ChunkerPool | undefined;

  afterEach(async () => {
    await pool?.shutdown();
    pool = undefined;
  });

  it("carries the content type to the worker", async () => {
    pool = new ChunkerPool(1, RECIPES);
    const { chunks } = await pool.processFile(FILE, RECIPE, "markdown");

    expect(chunks.map((c) => c.content)).toEqual([EMBEDDED]);
    expect(chunks[0].metadata.recipe?.paths).toEqual(["src/http/**"]);
  });

  it("rejects an invalid recipe with a RecipeFormatError naming the field and the reason, then goes on", async () => {
    pool = new ChunkerPool(1, RECIPES);
    const rejection = await pool
      .processFile(FILE, "---\nwhen: [a]\n---\n", "markdown")
      .then(() => undefined)
      .catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(RecipeFormatError);
    expect(rejection).toMatchObject({ field: "what", reason: expect.stringMatching(/\S/) });
    expect((await pool.processFile(FILE, RECIPE, "markdown")).chunks).toHaveLength(1);
  });
});
