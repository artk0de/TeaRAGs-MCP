import { chmodSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { detectEslintConfig } from "../../../../../src/core/adapters/boundary-linters/eslint/detect.js";
import { readEslintRenderFacts } from "../../../../../src/core/adapters/boundary-linters/eslint/render-facts.js";
import { renderEslintBoundaries } from "../../../../../src/core/adapters/boundary-linters/eslint/render.js";
import { CONTRACT_POLICY } from "../boundary-linter-contract.js";
import { createTemporaryBoundaryProject, type TemporaryBoundaryProject } from "../temporary-boundary-project.js";

const opened: TemporaryBoundaryProject[] = [];
afterEach(() => {
  for (const project of opened.splice(0)) project.cleanup();
});

function projectRoot(files: Record<string, string>): string {
  const project = createTemporaryBoundaryProject(
    Object.entries(files).map(([relPath, content]) => ({ relPath, content })),
  );
  opened.push(project);
  return project.root;
}

const hintOf = (files: Record<string, string>): string =>
  renderEslintBoundaries(CONTRACT_POLICY, readEslintRenderFacts(projectRoot(files))).wiringHint;

describe("detectEslintConfig without a root config", () => {
  it.each(["eslint.config.mjs", ".eslintrc.json"])("answers unsupported for a package's %s", (fileName) => {
    const configPath = `packages/web/${fileName}`;
    expect(detectEslintConfig(projectRoot({ [configPath]: "" }))).toEqual({
      state: "unsupported",
      configPath,
      reason: expect.stringContaining("flat config at the project root") as string,
    });
  });

  it("answers unsupported for a package's eslintConfig in package.json", () => {
    const root = projectRoot({ "packages/web/package.json": '{ "eslintConfig": {} }' });
    expect(detectEslintConfig(root)).toMatchObject({ state: "unsupported", configPath: "packages/web/package.json" });
  });

  it("treats a root package.json#eslintConfig like .eslintrc.json", () => {
    const legacy = detectEslintConfig(projectRoot({ ".eslintrc.json": "{}" }));
    expect(detectEslintConfig(projectRoot({ "package.json": '{ "eslintConfig": {} }' }))).toEqual({
      ...legacy,
      configPath: "package.json",
    });
  });

  it.each([
    ["node_modules", { "node_modules/pkg/eslint.config.js": "" }],
    ["a dot directory", { ".cache/eslint.config.js": "" }],
    ["a directory the root ignores", { ".gitignore": "dist/\n", "dist/eslint.config.js": "" }],
    ["a directory its parent ignores", { "apps/.gitignore": "/out\n", "apps/out/eslint.config.js": "" }],
    ["a nested repository", { "vendor/.git": "", "vendor/eslint.config.js": "" }],
    ["a directory deeper than the bound", { "a/b/c/d/e/eslint.config.js": "" }],
    ["a package.json that does not parse", { "packages/web/package.json": "{" }],
  ])("does not look into %s", (_case, files: Record<string, string>) => {
    expect(detectEslintConfig(projectRoot(files))).toEqual({ state: "absent" });
  });

  it("stops after a bounded number of directories", () => {
    const files = Object.fromEntries(Array.from({ length: 600 }, (_, index) => [`d${1000 + index}/x`, ""]));
    expect(detectEslintConfig(projectRoot({ ...files, "z/eslint.config.js": "" }))).toEqual({ state: "absent" });
  });

  it("leaves nested configs out when the root has one", () => {
    const root = projectRoot({ "eslint.config.js": "", "packages/web/eslint.config.js": "" });
    expect(detectEslintConfig(root)).toEqual({ state: "supported", configPath: "eslint.config.js" });
  });
});

describe("the ESLint wiring hint", () => {
  it("names the root config the project has", () => {
    const hint = hintOf({ "eslint.config.mjs": "" });
    expect(hint).toContain("In eslint.config.mjs, ");
    expect(hint).toContain('import boundaries from "./.tea-rags/generated/boundaries.eslint.mjs";');
  });

  it("gives every nested flat config the path relative to itself", () => {
    const hint = hintOf({ "eslint.config.js": "", "packages/web/eslint.config.js": "", "tools/eslint.config.cjs": "" });
    expect(hint).toContain(
      'packages/web/eslint.config.js: import boundaries from "../../.tea-rags/generated/boundaries.eslint.mjs";',
    );
    expect(hint).toContain(
      'tools/eslint.config.cjs: module.exports = [/* existing entries */ ...require("../.tea-rags/generated/boundaries.eslint.mjs").default];',
    );
  });
});

describe("ESLint configs that govern nothing declared", () => {
  const ownsPackages = (relPath: string): boolean => relPath.startsWith("packages/");

  it("lists only the nested configs over files a layer owns in the wiring hint", () => {
    const root = projectRoot({
      "eslint.config.js": "",
      "packages/web/eslint.config.js": "",
      "packages/web/index.ts": "",
      "tools/eslint.config.js": "",
      "tools/run.js": "",
      "packages/web/fixtures/app/eslint.config.js": "",
      "packages/web/fixtures/app/a.js": "",
    });

    expect(readEslintRenderFacts(root, ownsPackages).linterConfigPaths).toEqual([
      "eslint.config.js",
      "packages/web/eslint.config.js",
    ]);
  });

  it("supports a root config whatever the layers own", () => {
    const root = projectRoot({ "eslint.config.js": "" });
    expect(detectEslintConfig(root, () => false)).toEqual({ state: "supported", configPath: "eslint.config.js" });
  });

  it("tolerates a .gitignore that is a directory", () => {
    const root = projectRoot({ ".gitignore/x": "", "packages/web/eslint.config.js": "" });
    expect(detectEslintConfig(root)).toMatchObject({ state: "unsupported" });
  });

  it("tolerates an unreadable .gitignore", () => {
    const root = projectRoot({ "apps/.gitignore": "web/\n", "apps/web/eslint.config.js": "" });
    chmodSync(join(root, "apps/.gitignore"), 0o000);
    expect(detectEslintConfig(root)).toMatchObject({ configPath: "apps/web/eslint.config.js" });
  });
});
