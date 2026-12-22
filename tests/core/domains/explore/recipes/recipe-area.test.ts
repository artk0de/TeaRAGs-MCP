import { describe, expect, it } from "vitest";

import { recipeAreaDepth, recipeCoversPath } from "../../../../../src/core/domains/explore/recipes/recipe-area.js";

const ADAPTERS = ["src/core/adapters/**"];

describe("recipeCoversPath", () => {
  it.each([
    ["a file inside the area", ADAPTERS, "src/core/adapters/http/client.ts", true],
    ["a file outside the area", ADAPTERS, "src/cli/index.ts", false],
    ["a sibling sharing the name prefix", ADAPTERS, "src/core/adapters-old/a.ts", false],
    ["any glob of several", ["src/cli/**", "src/mcp/**"], "src/mcp/a.ts", true],
    ["a project-wide area", ["**"], "README.md", true],
    ["a file under a dot directory", ["**"], ".github/workflows/ci.yml", true],
    ["an escaped literal directory", ["app/\\[id\\]/**"], "app/[id]/page.tsx", true],
  ])("judges %s", (_case, paths, relativePath, expected) => {
    expect(recipeCoversPath(paths, relativePath)).toBe(expected);
  });

  it.each([
    ["the area's own directory", ADAPTERS, "src/core/adapters", true],
    ["a directory below the area", ADAPTERS, "src/core/adapters/embeddings", true],
    ["a directory holding the area", ADAPTERS, "src/core", true],
    ["a directory beside the area", ADAPTERS, "src/core/domains", false],
    ["a directory whose files the glob names by extension", ["src/api/*.ts"], "src/api", true],
    ["a directory deeper than the glob reaches", ["src/api/*.ts"], "src/api/public", false],
    ["a directory below a mid-path globstar", ["src/**/recipes/*.md"], "src/core", true],
    ["a directory of a brace alternative with slashes", ["{src/core,tests}/api/*.ts"], "src/core/api", true],
    ["a dotted directory, marked by its trailing slash", ["pkg/v1.2/*.ts"], "pkg/v1.2/", true],
    ["the project root", ADAPTERS, ".", true],
  ])("judges %s", (_case, paths, relativePath, expected) => {
    expect(recipeCoversPath(paths, relativePath)).toBe(expected);
  });

  it("does not read a file name as a directory of a deeper glob", () => {
    expect(recipeCoversPath(["src/*/*.ts"], "src/cli.ts")).toBe(false);
  });

  it("normalises a leading ./ and a trailing slash", () => {
    expect(recipeCoversPath(ADAPTERS, "./src/core/adapters/a.ts")).toBe(true);
    expect(recipeCoversPath(ADAPTERS, "./src/core/adapters/")).toBe(true);
  });

  it("a negated glob carves files out of the area", () => {
    const paths = ["src/**", "!src/generated/**"];
    expect(recipeCoversPath(paths, "src/generated/a.ts")).toBe(false);
    expect(recipeCoversPath(paths, "src/generated")).toBe(false);
    expect(recipeCoversPath(paths, "src/core/a.ts")).toBe(true);
  });
});

describe("recipeAreaDepth", () => {
  it("counts the literal directories, the widest glob deciding", () => {
    expect(recipeAreaDepth(["**"])).toBe(0);
    expect(recipeAreaDepth(ADAPTERS)).toBe(3);
    expect(recipeAreaDepth(["src/core/adapters/**", "src/**"])).toBe(1);
    expect(recipeAreaDepth(["app/\\[id\\]/**"])).toBe(2);
  });
});
