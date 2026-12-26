import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { ESLint } from "eslint";
import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";

import { EslintBoundaryLinterAdapter } from "../../../../../src/core/adapters/boundary-linters/index.js";
import { ProjectConfigDir } from "../../../../../src/core/adapters/filesystem/project-config-dir.js";
import type { BoundaryLinterImport } from "../../../../../src/core/contracts/types/boundary-linter.js";
import type { BoundaryLayer } from "../../../../../src/core/contracts/types/boundary-policy.js";
import { compileBoundaryPolicy } from "../../../../../src/core/primitives/boundaries/index.js";
import { createTemporaryBoundaryProject, type TemporaryBoundaryProject } from "../temporary-boundary-project.js";
import { createEslintProject, PARSER_IMPORT, TYPESCRIPT_ESLINT_IMPORT } from "./eslint-project.js";

const CORE_RULE = "no-restricted-imports";
const TS_RULE = "@typescript-eslint/no-restricted-imports";
const adapter = new EslintBoundaryLinterAdapter();
const opened: TemporaryBoundaryProject[] = [];

afterEach(() => {
  for (const project of opened.splice(0)) project.cleanup();
});

interface RestrictedZone {
  files: string[];
  ignores?: string[];
  /** Rule settings by rule id. */
  rules: Record<string, unknown>;
}

function openProject(zones: RestrictedZone[], sources: string[]): TemporaryBoundaryProject {
  const config = `${PARSER_IMPORT}\n${TYPESCRIPT_ESLINT_IMPORT}\nexport default [
    { files: ["**/*.ts"], languageOptions: { parser }, plugins: { "@typescript-eslint": tseslint.plugin } },
    ...${JSON.stringify(zones)},
  ];`;
  const project = createEslintProject({
    "package.json": '{ "type": "module" }',
    "eslint.config.js": config,
    ...Object.fromEntries(sources.map((relPath) => [relPath, ""])),
  });
  opened.push(project);
  return project;
}

const restrict = (files: string[], options: unknown, ruleId = TS_RULE): RestrictedZone => ({
  files,
  rules: { [ruleId]: ["error", options] },
});

/** The draft as a user would save it, read back by the repository's own reader. */
function readBack({ root, writeFiles }: TemporaryBoundaryProject, { ruleSet }: BoundaryLinterImport) {
  const layers = Object.fromEntries(ruleSet.layers.map(({ name, ...layer }) => [name, layer]));
  writeFiles([{ relPath: ".tea-rags/boundaries.yml", content: stringify({ version: 1, layers }) }]);
  return new ProjectConfigDir(root).readBoundaries()!;
}

/** Every ordered pair on which the draft and the project's linter disagree. */
async function disagreements(project: TemporaryBoundaryProject, imported: BoundaryLinterImport, sources: string[]) {
  const { judge } = compileBoundaryPolicy(readBack(project, imported));
  const eslint = new ESLint({ cwd: project.root });
  const found: string[] = [];
  for (const source of sources) {
    for (const target of sources.filter((path) => path !== source)) {
      const relative = posix.relative(posix.dirname(source), target).replace(/\.ts$/, ".js");
      const specifier = relative.startsWith(".") ? relative : `./${relative}`;
      for (const typeOnly of [true, false]) {
        const [result] = await eslint.lintText(`import ${typeOnly ? "type " : ""}{ A } from "${specifier}";`, {
          filePath: posix.join(project.root, source),
        });
        const forbiddenByLinter = result.messages.length > 0;
        const forbiddenByDraft = judge({ source, target, typeOnly }).kind === "forbidden";
        if (forbiddenByLinter !== forbiddenByDraft) {
          found.push(`${source} -> ${target}${typeOnly ? " (type)" : ""}: linter ${String(forbiddenByLinter)}`);
        }
      }
    }
  }
  return found;
}

const layerNamed = ({ ruleSet }: BoundaryLinterImport, name: string): BoundaryLayer | undefined =>
  ruleSet.layers.find((layer) => layer.name === name);

describe("EslintBoundaryLinterAdapter#importRules", () => {
  it.each([CORE_RULE, TS_RULE])("drafts a one-way restriction of %s as two layers", async (ruleId) => {
    const sources = ["src/a/x.ts", "src/b/x.ts", "src/index.ts"];
    const project = openProject([restrict(["src/a/**"], { patterns: ["**/b/**"] }, ruleId)], sources);

    const imported = await adapter.importRules(project.root);

    expect(imported.ruleSet).toEqual({
      source: "eslint.config.js",
      layers: [
        { name: "a", paths: ["src/a/**"], mayDependOn: [] },
        { name: "b", paths: ["src/b/**"], mayDependOn: [{ layer: "a" }] },
      ],
      exceptions: [],
    });
    expect(imported.untranslated).toEqual([]);
    expect(await disagreements(project, imported, sources)).toEqual([]);
  });

  it("reproduces overlapping restrictions of three layers, pair by pair", async () => {
    const sources = [
      "src/index.ts",
      "src/api/x.ts",
      "src/api/deep/y.ts",
      "src/api/public/z.ts",
      "src/domain/x.ts",
      "src/domain/api/inner.ts",
      "src/domain/x.test.ts",
      "src/domain/y.ts",
      "src/domain/legacy.ts",
      "src/infra/x.ts",
      "src/infra/errors.ts",
      "src/infra/deep/er/x.ts",
    ];
    const project = openProject(
      [
        restrict(["src/api/**"], { patterns: [{ group: ["**/infra/**", "!**/infra/errors*"] }] }),
        restrict(["src/domain/**"], {
          patterns: [{ group: ["**/api/**"] }, { regex: "/infra/", allowTypeImports: true }],
        }),
        // Both rules hold at once here; the core one is stricter about types.
        restrict(["src/domain/y.ts"], { patterns: [{ regex: "/infra/errors" }] }, CORE_RULE),
        restrict(["src/infra/**"], { paths: ["../index.js", "../index"], patterns: ["../api/**", "**/domain/**"] }),
        { files: ["src/domain/legacy.ts", "**/*.test.ts"], rules: { [TS_RULE]: "off" } },
      ],
      sources,
    );

    const imported = await adapter.importRules(project.root);

    expect(await disagreements(project, imported, sources)).toEqual([]);
    expect(imported.untranslated).toEqual([]);
    expect(layerNamed(imported, "domain/x.ts")?.mayDependOn).toContainEqual({ layer: "infra", typeOnly: true });
  });

  it("covers colocated files with a rule of their own by their suffix", async () => {
    const sources = ["src/a/x.ts", "src/a/x.test.ts", "src/a/deep/y.ts", "src/a/deep/y.test.ts", "src/b/x.ts"];
    const project = openProject(
      [{ ...restrict(["src/a/**"], { patterns: ["**/b/**"] }), ignores: ["**/*.test.ts"] }],
      sources,
    );

    const imported = await adapter.importRules(project.root);

    expect(imported.ruleSet.layers.map(({ paths }) => paths)).toEqual([
      ["src/a/**/*.test.ts"],
      ["src/a/**"],
      ["src/b/**"],
    ]);
    expect(await disagreements(project, imported, sources)).toEqual([]);
  });

  it("quotes glob characters of directory names and keeps layer names apart", async () => {
    const sources = ["src/[id]/x.ts", "src/(group)/x.ts", "src/2024/x.ts", "src/b/ui/x.ts", "src/c/ui/x.ts"];
    const project = openProject(
      [
        restrict(["src/b/**"], { patterns: ["**/c/**", "**/2024/**"] }),
        restrict(["src/c/**"], { patterns: [{ regex: "\\[id\\]|\\(group\\)" }, { group: ["**/b/**"] }] }),
      ],
      sources,
    );
    const imported = await adapter.importRules(project.root);
    expect(await disagreements(project, imported, sources)).toEqual([]);
  });

  it("tells a restricted file of the layer apart from its directory", async () => {
    const sources = ["src/a/x.ts", "src/b/x.ts", "src/b/errors.ts", "src/b/y.ts"];
    const project = openProject([restrict(["src/a/**"], { patterns: ["**/b/errors", "**/b/errors.js"] })], sources);
    const imported = await adapter.importRules(project.root);
    expect(layerNamed(imported, "errors.ts")).toEqual({
      name: "errors.ts",
      paths: ["src/b/errors.ts"],
      mayDependOn: [{ layer: "a" }],
    });
    expect(await disagreements(project, imported, sources)).toEqual([]);
  });

  it("lists what has no exact translation, with the rule's own text and the reason", async () => {
    const project = openProject(
      [
        restrict(["src/a/**"], {
          paths: ["node:fs", { name: "../b/x.js", importNames: ["B"] }],
          patterns: [
            { group: ["**/b/**", "lodash/*"] },
            { group: ["**/c/**"], importNamePattern: "^_" },
            { group: ["**/d/x"] },
          ],
        }),
        { files: ["src/c/**"], rules: { [CORE_RULE]: ["warn", { patterns: ["**/a/**"] }] } },
      ],
      ["src/a/x.ts", "src/b/x.ts", "src/c/x.ts", "src/d/x.ts"],
    );

    const { ruleSet, untranslated } = await adapter.importRules(project.root);

    expect(untranslated).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/paths "node:fs".*src\/a.*no import between the project's files/),
        expect.stringMatching(/"\.\.\/b\/x\.js".*"B".*only some/),
        expect.stringMatching(/"lodash\/\*".*no import between/),
        expect.stringMatching(/\*\*\/c\/\*\*.*\^_.*only some/),
        expect.stringMatching(/"\*\*\/d\/x".*with and without an extension/),
        expect.stringMatching(/\*\*\/a\/\*\*.*src\/c.*warning/),
      ]),
    );
    expect(untranslated).toHaveLength(6);
    // An untranslated rule never reaches the draft.
    expect(ruleSet.layers.map(({ name }) => name)).toEqual(["a", "b"]);
  });

  it("lists matches far from the restricted files instead of drafting them", async () => {
    const project = openProject(
      [restrict(["src/a/**"], { patterns: ["**/b/**"] })],
      ["src/a/x.ts", "src/b/x.ts", "tests/b/x.ts"],
    );
    const { ruleSet, untranslated } = await adapter.importRules(project.root);
    expect(ruleSet.layers.map(({ name }) => name)).toEqual(["a", "b"]);
    expect(untranslated).toEqual([expect.stringMatching(/"\*\*\/b\/\*\*".*tests\//)]);
  });

  it("draws the layers among the restricted file's neighbours, though it shares their directory", async () => {
    const project = openProject(
      [restrict(["src/index.ts"], { patterns: ["**/core/**", "core-*"] })],
      ["src/index.ts", "src/core/x.ts", "tests/core/core-x.ts"],
    );
    const { ruleSet, untranslated } = await adapter.importRules(project.root);
    expect(ruleSet.layers.map(({ paths }) => paths)).toEqual([["src/index.ts"], ["src/core/**"]]);
    expect(untranslated).toEqual([expect.stringMatching(/tests\//)]);
  });

  it("says that a directory import escapes the patterns", async () => {
    const project = openProject(
      [restrict(["src/a/**"], { patterns: ["**/b/**"] })],
      ["src/a/x.ts", "src/b/x.ts", "src/b/index.ts"],
    );
    const { ruleSet, untranslated } = await adapter.importRules(project.root);
    expect(ruleSet.layers.map(({ paths }) => paths)).toEqual([["src/a/**"], ["src/b/**"]]);
    expect(untranslated).toEqual([expect.stringMatching(/"\*\*\/b\/\*\*".*"\.\.\/b"/)]);
  });

  it("lists the restrictions on files that no layer is drawn from", async () => {
    const project = openProject(
      [restrict(["src/a/**/*.vue"], { patterns: ["**/b/**"] }, CORE_RULE)],
      ["src/a/view.vue", "src/a/notes.md", "src/a/x.ts", "src/b/x.ts"],
    );
    expect(await adapter.importRules(project.root)).toEqual({
      ruleSet: { source: "eslint.config.js", layers: [], exceptions: [] },
      untranslated: [
        'no-restricted-imports patterns {"group":["**/b/**"]} (in src/a): TeaRAGs draws layers from script files',
      ],
    });
  });

  it("does not list matches in files that ESLint ignores", async () => {
    const project = openProject(
      [restrict(["src/a/**"], { patterns: ["**/b/**"] })],
      ["src/a/x.ts", "src/b/x.ts", "build/b/x.js"],
    );
    const config = readFileSync(join(project.root, "eslint.config.js"), "utf8");
    project.writeFiles([
      {
        relPath: "eslint.config.js",
        content: config.replace("export default [", 'export default [{ ignores: ["build/**"] },'),
      },
    ]);
    const { ruleSet, untranslated } = await adapter.importRules(project.root);
    expect(ruleSet.layers.map(({ name }) => name)).toEqual(["a", "b"]);
    expect(untranslated).toEqual([]);
  });

  it("drafts nothing for a project without restrictions", async () => {
    const project = openProject([], ["src/a/x.ts"]);
    expect(await adapter.importRules(project.root)).toEqual({
      ruleSet: { source: "eslint.config.js", layers: [], exceptions: [] },
      untranslated: [],
    });
  });

  it("names the root of a project that has no ESLint", async () => {
    const project = createTemporaryBoundaryProject([{ relPath: "eslint.config.js", content: "export default [];" }]);
    opened.push(project);
    await expect(adapter.importRules(project.root)).rejects.toThrow(project.root);
  });
});
