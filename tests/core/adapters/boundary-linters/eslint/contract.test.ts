import { existsSync } from "node:fs";
import { join } from "node:path";

import { ESLint } from "eslint";
import { afterEach, describe, expect, it } from "vitest";

import { ESLINT_BOUNDARIES_FILE } from "../../../../../src/core/adapters/boundary-linters/eslint/render.js";
import { EslintBoundaryLinterAdapter } from "../../../../../src/core/adapters/boundary-linters/index.js";
import type { BoundaryPolicy } from "../../../../../src/core/contracts/types/boundary-policy.js";
import {
  boundaryPolicyOf,
  CONTRACT_POLICY,
  describeBoundaryLinterContract,
  unenforcedBoundaryCases,
  type BoundaryLinterContractHarness,
} from "../boundary-linter-contract.js";
import { createTemporaryBoundaryProject, type TemporaryBoundaryProject } from "../temporary-boundary-project.js";
import { createEslintProject, PARSER_IMPORT } from "./eslint-project.js";

const adapter = new EslintBoundaryLinterAdapter();
const CONFIG = "eslint.config.js";
const PACKAGE = { "package.json": '{ "type": "module" }' };
const IMPORT_BOUNDARIES = `import boundaries from "./${ESLINT_BOUNDARIES_FILE}";`;
const TS_ENTRY = `{ files: ["**/*.ts"], languageOptions: { parser } }`;
const SOURCES = { "src/orders/x.ts": "", "src/orders/deep/x.ts": "", "src/billing/x.ts": "" };

/** `lateEntries` come after the generated rules, where an override takes effect. */
function wiredConfig(lateEntries = "", entries = TS_ENTRY): string {
  return `${PARSER_IMPORT}\n${IMPORT_BOUNDARIES}\nexport default [${entries}, ...boundaries, ${lateEntries}];\n`;
}

const wiredProject = (config = wiredConfig(), files: Record<string, string> = SOURCES): TemporaryBoundaryProject =>
  createEslintProject({ ...PACKAGE, [CONFIG]: config, ...files });

async function reportsImport(
  { root }: TemporaryBoundaryProject,
  { source, target, typeOnly }: { source: string; target: string; typeOnly: boolean },
): Promise<boolean> {
  const specifier = `${"../".repeat(source.split("/").length - 1)}${target}`;
  const [result] = await new ESLint({ cwd: root }).lintText(
    `import ${typeOnly ? "type " : ""}{ x } from "${specifier}";`,
    { filePath: join(root, source) },
  );
  return result.messages.some(({ ruleId }) => ruleId === "tea-rags/boundaries");
}

const eslintHarness: BoundaryLinterContractHarness = {
  adapter,
  reportsImport,
  createProject: () => wiredProject(),
  createUnwiredProject: () => ({
    project: wiredProject(`${PARSER_IMPORT}\nexport default [${TS_ENTRY}];\n`),
    relPaths: [CONFIG],
  }),
  createProjectWithoutLinter: () => createTemporaryBoundaryProject([]),
  createOverriddenProject: () => ({
    project: wiredProject(wiredConfig(`{ files: ["src/billing/**"], rules: { "tea-rags/boundaries": "off" } }`)),
    relPaths: ["src/billing"],
  }),
  createInexpressibleCase: () => ({
    project: wiredProject(wiredConfig(), {
      ...SOURCES,
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@out/*": ["/elsewhere/*"] } } }),
    }),
    policy: CONTRACT_POLICY,
    ruleName: "@out/*",
  }),
};

describeBoundaryLinterContract("ESLint", eslintHarness);

describe("the contract's proof of enforcement", () => {
  it("fails an adapter that renders an empty rule", async () => {
    const enforcesNothing = new EslintBoundaryLinterAdapter();
    enforcesNothing.render = (policy, facts) => {
      const rendering = adapter.render(policy, facts);
      return {
        ...rendering,
        files: rendering.files.map(({ relPath }) => ({ relPath, content: "export default [];\n" })),
      };
    };

    const unenforced = await unenforcedBoundaryCases({ ...eslintHarness, adapter: enforcesNothing });

    expect(unenforced).toContain("an undeclared dependency (type-only: false): not reported");
  });
});

describe("EslintBoundaryLinterAdapter#verify", () => {
  const opened: TemporaryBoundaryProject[] = [];
  afterEach(() => {
    for (const project of opened.splice(0)) project.cleanup();
  });

  function open(project: TemporaryBoundaryProject, policy: BoundaryPolicy = CONTRACT_POLICY): TemporaryBoundaryProject {
    opened.push(project);
    project.writeFiles(adapter.render(policy, adapter.readRenderFacts(project.root)).files);
    return project;
  }

  const verify = async ({ root }: TemporaryBoundaryProject, policy = CONTRACT_POLICY) => adapter.verify(root, policy);
  const STALE = { state: "stale", relPaths: [ESLINT_BOUNDARIES_FILE] };

  it.each([
    ["does not parse", "export default [];\n# edited by hand\n"],
    ["throws", "export default missingName;\n"],
    ["exports nothing", "\n"],
  ])("answers stale for a generated file whose edit %s", async (_edit, content) => {
    const project = open(wiredProject());
    project.writeFiles([{ relPath: ESLINT_BOUNDARIES_FILE, content }]);
    expect(await verify(project)).toEqual(STALE);
  });

  it.each([
    ["is missing", undefined],
    ["does not parse", "# edited by hand\n"],
  ])("answers stale for a CommonJS config whose generated file %s", async (_state, content) => {
    const project = createEslintProject({
      "eslint.config.cjs": `module.exports = [...require("./${ESLINT_BOUNDARIES_FILE}").default];`,
      ...(content === undefined ? {} : { [ESLINT_BOUNDARIES_FILE]: content }),
      ...SOURCES,
    });
    opened.push(project);
    expect(await verify(project)).toEqual(STALE);
  });

  it("answers inSync once a missing or broken generated file is written, within one process", async () => {
    const project = wiredProject();
    opened.push(project);
    const { files } = adapter.render(CONTRACT_POLICY, adapter.readRenderFacts(project.root));
    expect(await verify(project)).toEqual(STALE);
    project.writeFiles(files);
    expect(await verify(project)).toEqual({ state: "inSync" });
  });

  it("passes on any other failure to load the config, even beside a missing or broken generated file", async () => {
    const project = wiredProject(`throw new Error("config is broken");`);
    opened.push(project);
    expect(existsSync(join(project.root, ESLINT_BOUNDARIES_FILE))).toBe(false);
    await expect(verify(project)).rejects.toThrow("config is broken");
    project.writeFiles([{ relPath: ESLINT_BOUNDARIES_FILE, content: "# broken\n" }]);
    await expect(verify(project)).rejects.toThrow("config is broken");
  });

  it("passes on another missing module", async () => {
    const project = open(wiredProject(`import "./absent.js";\n${wiredConfig()}`));
    project.writeFiles([{ relPath: ESLINT_BOUNDARIES_FILE, content: "# broken\n" }]);
    await expect(verify(project)).rejects.toThrow("absent.js");
  });

  it.each([
    ["a warning", `"warn"`],
    ["other options", `["error", { layers: [] }]`],
  ])("answers overridden for %s", async (_override, setting) => {
    const override = `{ files: ["src/orders/deep/**"], rules: { "tea-rags/boundaries": ${setting} } }`;
    expect(await verify(open(wiredProject(wiredConfig(override))))).toEqual({
      state: "overridden",
      relPaths: ["src/orders/deep"],
    });
  });

  it("answers overridden for directories whose files no config entry matches", async () => {
    const project = open(
      wiredProject(wiredConfig("", `{ files: ["src/billing/**/*.ts"], languageOptions: { parser } }`)),
    );
    expect(await verify(project)).toEqual({ state: "overridden", relPaths: ["src/orders", "src/orders/deep"] });
  });

  it("answers overridden when the rule is off everywhere, since the config does load it", async () => {
    const project = open(wiredProject(wiredConfig(`{ rules: { "tea-rags/boundaries": "off" } }`)));
    expect(await verify(project)).toEqual({
      state: "overridden",
      relPaths: ["src/billing", "src/orders", "src/orders/deep"],
    });
  });

  const off = (files: string): string => `{ files: ["${files}"], rules: { "tea-rags/boundaries": "off" } }`;

  it("names a file that no config entry matches, though its neighbour is linted", async () => {
    const sources = { "src/orders/x.js": "", "src/orders/z.ts": "", "src/billing/x.js": "" };
    const project = open(wiredProject(wiredConfig("", `{ rules: {} }`), sources));
    expect(await verify(project)).toEqual({ state: "overridden", relPaths: ["src/orders/z.ts"] });
  });

  it("names the one file the rule is off for", async () => {
    const sources = { ...SOURCES, "src/orders/z.ts": "" };
    const project = open(wiredProject(wiredConfig(off("src/orders/z.ts")), sources));
    expect(await verify(project)).toEqual({ state: "overridden", relPaths: ["src/orders/z.ts"] });
  });

  it("names test files by themselves, and a directory only when all its files are unenforced", async () => {
    const sources = {
      ...SOURCES,
      "src/orders/a.test.ts": "",
      "src/orders/y.test.ts": "",
      "src/billing/spec/a.test.ts": "",
      "src/billing/spec/b.test.ts": "",
    };
    const project = open(wiredProject(wiredConfig(off("**/*.test.ts")), sources));
    expect(await verify(project)).toEqual({
      state: "overridden",
      relPaths: ["src/billing/spec", "src/orders/a.test.ts", "src/orders/y.test.ts"],
    });
  });

  it("answers inSync when the rule runs on every file that ESLint has a config for", async () => {
    const sources = {
      ...SOURCES,
      "src/orders/a.test.ts": "",
      "src/orders/b.js": "",
      "src/orders/view.vue": "",
      "src/orders/README.md": "",
    };
    expect(await verify(open(wiredProject(wiredConfig(), sources)))).toEqual({ state: "inSync" });
  });

  it("asks about a file of another extension that the config covers", async () => {
    const entries = `${TS_ENTRY}, { files: ["**/*.vue"] }`;
    const sources = { ...SOURCES, "src/orders/view.vue": "" };
    const project = open(wiredProject(wiredConfig(off("**/*.vue"), entries), sources));
    expect(await verify(project)).toEqual({ state: "overridden", relPaths: ["src/orders/view.vue"] });
  });

  it("says that the generated file was edited when its edit breaks the config", async () => {
    const project = open(wiredProject());
    project.writeFiles([{ relPath: ESLINT_BOUNDARIES_FILE, content: "export default 5;\n" }]);
    await expect(verify(project)).rejects.toMatchObject({
      code: "INFRA_PROJECT_ESLINT_CONFIG_FAILED",
      message: expect.stringContaining(
        `${ESLINT_BOUNDARIES_FILE} differs from what \`tea-rags boundaries sync\` writes`,
      ),
      cause: expect.any(TypeError),
    });
  });

  it("samples no file that ESLint ignores or that no layer holds", async () => {
    const late = `{ ignores: ["src/billing/ignored/**", "src/billing/a.ts"] },
      { files: ["src/billing/a.ts", "src/other/**"], rules: { "tea-rags/boundaries": "off" } }`;
    const project = open(
      wiredProject(wiredConfig(late), {
        ...SOURCES,
        "src/billing/a.ts": "",
        "src/billing/ignored/x.ts": "",
        "src/other/x.ts": "",
        "src/orders/node_modules/dep/index.js": "",
      }),
    );
    expect(await verify(project)).toEqual({ state: "inSync" });
  });

  it("checks the wiring of a project with no file in any layer", async () => {
    const policy = boundaryPolicyOf({ name: "future", paths: ["future/**"], mayDependOn: [] });
    expect(await verify(open(wiredProject(), policy), policy)).toEqual({ state: "inSync" });
    const unwired = open(wiredProject(`export default [{ rules: {} }];`), policy);
    expect(await verify(unwired, policy)).toEqual({ state: "notWired", relPaths: [CONFIG] });
  });

  it("names a nested config that does not load the rules", async () => {
    const nested = "src/billing/eslint.config.js";
    const project = open(wiredProject(wiredConfig(), { ...SOURCES, [nested]: "export default [{ rules: {} }];" }));
    expect(await verify(project)).toEqual({ state: "notWired", relPaths: [nested] });
  });

  it("names the root of a project that has no ESLint", async () => {
    const project = createTemporaryBoundaryProject([{ relPath: CONFIG, content: "export default [];" }]);
    opened.push(project);
    await expect(verify(project)).rejects.toMatchObject({
      code: "INFRA_PROJECT_ESLINT_MISSING",
      message: expect.stringContaining(project.root),
    });
  });
});
