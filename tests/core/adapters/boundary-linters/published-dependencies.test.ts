import { globSync, readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Packages the source loads: imports, re-exports, `import()` calls and types. */
function importedPackagesOf(source: string): string[] {
  return ts
    .preProcessFile(source, true, false)
    .importedFiles.map(({ fileName }) => fileName)
    .filter((specifier) => !specifier.startsWith("."))
    .map((specifier) =>
      specifier
        .split("/")
        .slice(0, specifier.startsWith("@") ? 2 : 1)
        .join("/"),
    );
}

describe("the boundary linter adapters", () => {
  it("import no package the published one lacks, types included (bd tea-rags-mcp-r8hme.55.15)", () => {
    const { devDependencies } = JSON.parse(readFileSync("package.json", "utf8")) as {
      devDependencies: Record<string, string>;
    };
    const files = globSync("src/core/adapters/boundary-linters/**/*.ts");
    const imported = files.flatMap((path) =>
      importedPackagesOf(readFileSync(path, "utf8")).map((name) => ({ path, name })),
    );

    expect(imported.some(({ name }) => name === "typescript")).toBe(true);
    expect(imported.filter(({ name }) => name in devDependencies)).toEqual([]);
  });

  it.each([
    ["a type import", 'import type { Linter } from "eslint";'],
    ["a multi-line import", 'import {\n  Linter,\n} from "eslint";'],
    ["an import() type", 'type Config = import("eslint").Linter.Config;'],
    ["a dynamic import", 'async function load() {\n  return await import("eslint");\n}'],
    ["a named re-export", 'export { Linter } from "eslint";'],
    ["a star re-export", 'export * from "eslint";'],
    ["a package subpath", 'import { defineConfig } from "eslint/config";'],
  ])("reads the package of %s", (_form, source) => {
    expect(importedPackagesOf(source)).toEqual(["eslint"]);
  });

  it("reads no package from a comment or a require resolved from the judged project", () => {
    const source = [
      '// import { Linter } from "eslint";',
      '/** Loads `import("eslint")`. */',
      'const manifest = requireFromRoot("eslint/package.json");',
    ].join("\n");

    expect(importedPackagesOf(source)).toEqual([]);
  });
});
