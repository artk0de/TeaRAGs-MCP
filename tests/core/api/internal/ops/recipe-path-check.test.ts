/** Globs of a recipe's `paths` that name no project file (bd tea-rags-mcp-hyp8y). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unmatchedRecipePathsIn } from "../../../../../src/core/api/internal/ops/recipe-path-check.js";

describe("unmatchedRecipePathsIn", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "recipe-path-check-"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/a.ts"), "");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("names each dead glob with its recipe, by recipe path", () => {
    expect(
      unmatchedRecipePathsIn(root, [
        { relativePath: "recipes/z.md", paths: ["src/gone/**"] },
        { relativePath: "recipes/b.md", paths: ["src/**", "lib/**", "src/old.ts"] },
        { relativePath: "recipes/a.md", paths: ["src/**"] },
      ]),
    ).toEqual([
      { path: "recipes/b.md", glob: "lib/**" },
      { path: "recipes/b.md", glob: "src/old.ts" },
      { path: "recipes/z.md", glob: "src/gone/**" },
    ]);
  });

  it("answers undefined when every glob names a file", () => {
    expect(unmatchedRecipePathsIn(root, [{ relativePath: "recipes/a.md", paths: ["**"] }])).toBeUndefined();
  });
});
