import { globSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

describe("the boundary linter adapters", () => {
  it("import no package the published one lacks, types included (bd tea-rags-mcp-r8hme.55.15)", () => {
    const { devDependencies } = JSON.parse(readFileSync("package.json", "utf8")) as {
      devDependencies: Record<string, string>;
    };
    const files = globSync("src/core/adapters/boundary-linters/**/*.ts");
    const imported = files.flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/^(?:import|export|\}) .*?from "([^".][^"]*)";$/gm)].map(
        ([, name]) => `${path}: ${name}`,
      ),
    );

    expect(imported.some((line) => line.endsWith(": typescript"))).toBe(true);
    expect(imported.filter((line) => line.split(": ")[1] in devDependencies)).toEqual([]);
  });
});
