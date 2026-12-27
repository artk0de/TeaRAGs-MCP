import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ESLint } from "eslint";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ESLINT_BOUNDARIES_FILE } from "../../../../../src/core/adapters/boundary-linters/eslint/render.js";
import { EslintBoundaryLinterAdapter } from "../../../../../src/core/adapters/boundary-linters/index.js";
import { boundaryPolicyOf, CONTRACT_POLICY } from "../boundary-linter-contract.js";
import { createTemporaryBoundaryProject, type TemporaryBoundaryProject } from "../temporary-boundary-project.js";
import { createEslintProject } from "./eslint-project.js";

const adapter = new EslintBoundaryLinterAdapter();
const CONFIG = "eslint.config.js";
const PACKAGE = { "package.json": '{ "type": "module" }' };
const opened: TemporaryBoundaryProject[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const project of opened.splice(0)) project.cleanup();
});

function open(project: TemporaryBoundaryProject): TemporaryBoundaryProject {
  opened.push(project);
  return project;
}

/** ESLint before 9.5 warns about an unmatched file as about an ignored one, so no warning may decide. */
function forbidLinting(): void {
  vi.spyOn(ESLint.prototype, "lintText").mockRejectedValue(new Error("lintText must not be called"));
}

/** A project wired to the generated rule, which only `.js` files and the given entries are linted in. */
function wiredProject(entries: string, sources: string[], prelude = ""): TemporaryBoundaryProject {
  const project = open(
    createEslintProject({
      ...PACKAGE,
      [CONFIG]: `${prelude}\nimport boundaries from "./${ESLINT_BOUNDARIES_FILE}";\nexport default [...boundaries, ${entries}];\n`,
      ...Object.fromEntries(sources.map((relPath) => [relPath, ""])),
    }),
  );
  project.writeFiles(adapter.render(CONTRACT_POLICY, adapter.readRenderFacts(project.root)).files);
  return project;
}

describe("EslintBoundaryLinterAdapter, a script file that ESLint gives no config", () => {
  const SOURCES = ["src/orders/x.js", "src/orders/y.ts", "src/billing/z.ts", "src/billing/out/built.ts"];

  it("verify names the unmatched files and leaves the ignored ones out, without linting", async () => {
    forbidLinting();
    const { root } = wiredProject(`{ ignores: ["src/billing/out/**", "src/billing/z.ts"] }`, SOURCES);
    expect(await adapter.verify(root, CONTRACT_POLICY)).toEqual({ state: "overridden", relPaths: ["src/orders/y.ts"] });
  });

  it.each(["cjsx", "mjsx", "ctsx", "mtsx"])("verify names an unmatched .%s file", async (extension) => {
    const { root } = wiredProject("", ["src/orders/x.js", `src/orders/y.${extension}`]);
    expect(await adapter.verify(root, CONTRACT_POLICY)).toEqual({
      state: "overridden",
      relPaths: [`src/orders/y.${extension}`],
    });
  });

  it("verify answers inSync when every file without a config is ignored", async () => {
    forbidLinting();
    const { root } = wiredProject(`{ ignores: ["**/*.ts"] }`, SOURCES);
    expect(await adapter.verify(root, CONTRACT_POLICY)).toEqual({ state: "inSync" });
  });

  it("importRules draws layers around unmatched files, without linting", async () => {
    forbidLinting();
    const restriction = { patterns: ["../b/**"] };
    const project = open(
      createEslintProject({
        ...PACKAGE,
        [CONFIG]: `export default [
          { files: ["src/a/**/*.js"], rules: { "no-restricted-imports": ["error", ${JSON.stringify(restriction)}] } },
          { ignores: ["src/b/out/**"] },
        ];`,
        "src/a/x.js": "",
        "src/b/y.ts": "",
        "src/b/out/built.ts": "",
      }),
    );
    const { ruleSet, untranslated } = await adapter.importRules(project.root);
    expect(ruleSet.layers.flatMap(({ paths }) => paths).sort()).toEqual(["src/a/**", "src/b/**"]);
    expect(untranslated).toEqual([]);
  });

  it("counts a file as unmatched when the settings for every file do not validate on it", async () => {
    // The plugin of the rule is registered for `.tsx` alone, so a `.ts` file cannot take the setting.
    const entries = `{ rules: { "other/rule": "error" } },
      { files: ["**/*.js", "**/*.tsx"], plugins: { other: { rules: { rule: { create: () => ({}) } } } } }`;
    const { root } = wiredProject(entries, ["src/orders/y.ts", "src/billing/x.tsx"]);
    expect(await adapter.verify(root, CONTRACT_POLICY)).toEqual({ state: "overridden", relPaths: ["src/orders"] });
  });

  it("evaluates the project's config once", async () => {
    const prelude = `import { appendFileSync } from "node:fs";
      appendFileSync(new URL("./evaluated", import.meta.url), "x");`;
    const { root } = wiredProject("", ["src/orders/x.js", "src/orders/y.ts"], prelude);
    await adapter.verify(root, CONTRACT_POLICY);
    expect(readFileSync(join(root, "evaluated"), "utf8")).toBe("x");
  });
});

describe("EslintBoundaryLinterAdapter, a project with an ESLint too old for a flat config", () => {
  function oldEslintProject(): TemporaryBoundaryProject {
    const project = open(createTemporaryBoundaryProject([]));
    mkdirSync(join(project.root, "node_modules/eslint"), { recursive: true });
    project.writeFiles([
      { relPath: CONFIG, content: "module.exports = [];" },
      { relPath: "node_modules/eslint/package.json", content: '{ "name": "eslint", "version": "8.56.0" }' },
      // Stands for the eslintrc class, which would answer from files that are not the flat config.
      {
        relPath: "node_modules/eslint/index.js",
        content: "exports.ESLint = class { calculateConfigForFile() {} };",
      },
    ]);
    return project;
  }

  it.each([
    ["verify", async (root: string) => adapter.verify(root, boundaryPolicyOf())],
    ["importRules", async (root: string) => adapter.importRules(root)],
  ])("%s fails, naming the found version and the minimal one", async (_operation, run) => {
    await expect(run(oldEslintProject().root)).rejects.toThrow(/ESLint 8\.56\.0 .*8\.57\.0/);
  });
});
