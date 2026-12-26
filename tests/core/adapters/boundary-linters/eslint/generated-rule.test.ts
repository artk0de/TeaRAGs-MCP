import { mkdirSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import * as typescriptParser from "@typescript-eslint/parser";
import { ESLint, Linter } from "eslint";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { readEslintRenderFacts } from "../../../../../src/core/adapters/boundary-linters/eslint/render-facts.js";
import { renderEslintBoundaries } from "../../../../../src/core/adapters/boundary-linters/eslint/render.js";
import { ProjectConfigDir } from "../../../../../src/core/adapters/filesystem/project-config-dir.js";
import type { BoundaryEdgeVerdict, BoundaryPolicy } from "../../../../../src/core/contracts/types/boundary-policy.js";
import { TS_SOURCE_PATH_RULES } from "../../../../../src/core/domains/language/typescript/resolver/program/ts-path-mapper.js";
import { compileBoundaryPolicy } from "../../../../../src/core/primitives/boundaries/index.js";
import {
  BOUNDARY_POLICY_CASES,
  DOMAIN_BOUNDARY_POLICY,
  PROJECT_BOUNDARY_POLICY,
  ROUTE_GROUP_BOUNDARY_POLICY,
} from "../../../primitives/boundaries/boundary-policy-cases.js";
import { createTemporaryBoundaryProject, type TemporaryBoundaryProject } from "../temporary-boundary-project.js";

const SOURCE = ".tea-rags/boundaries.yml";
const MCP_TO_API = `mcp may not depend on api (${SOURCE})`;

/** Loaded by ESLint itself, as in a user's project. The parser path is this repository's. */
const ESLINT_CONFIG = `
import * as parser from ${JSON.stringify(import.meta.resolve("@typescript-eslint/parser"))};
import boundaries from "./.tea-rags/generated/boundaries.eslint.mjs";
export default [{ files: ["**/*.{ts,tsx,md}"], languageOptions: { parser } }, ...boundaries];
`;

type LintedMessage = Pick<Linter.LintMessage, "ruleId" | "message" | "line">;

interface LintedProject extends TemporaryBoundaryProject {
  lint: (relPath: string, code: string) => Promise<LintedMessage[]>;
}

function createLintedProject(policy: BoundaryPolicy, files: Record<string, string>): LintedProject {
  const project = createTemporaryBoundaryProject(
    Object.entries({ "eslint.config.mjs": ESLINT_CONFIG, ...files }).map(([relPath, content]) => ({
      relPath,
      content,
    })),
  );
  project.writeFiles(renderEslintBoundaries(policy, readEslintRenderFacts(project.root)).files);
  const eslint = new ESLint({ cwd: project.root });
  return {
    ...project,
    lint: async (relPath, code) => {
      const [result] = await eslint.lintText(code, { filePath: join(project.root, relPath) });
      return result.messages.map(({ ruleId, message, line }) => ({ ruleId, message, line }));
    },
  };
}

function emptyFiles(...relPaths: string[]): Record<string, string> {
  return Object.fromEntries(relPaths.map((relPath) => [relPath, ""]));
}

function layersPolicy(...layers: BoundaryPolicy["ruleSets"][number]["layers"]): BoundaryPolicy {
  return { ruleSets: [{ source: SOURCE, layers, exceptions: [] }] };
}

const temporaryProjects: TemporaryBoundaryProject[] = [];

function temporaryLintedProject(policy: BoundaryPolicy, files: Record<string, string>): LintedProject {
  const project = createLintedProject(policy, files);
  temporaryProjects.push(project);
  return project;
}

async function messagesOf(messages: Promise<LintedMessage[]>): Promise<string[]> {
  return (await messages).map(({ message }) => message);
}

afterEach(() => {
  for (const project of temporaryProjects.splice(0)) project.cleanup();
});

describe("the generated ESLint rule", () => {
  let project: LintedProject;

  beforeAll(() => {
    project = createLintedProject(PROJECT_BOUNDARY_POLICY, {
      ...emptyFiles(
        "src/core/api/internal/x.ts",
        "src/core/api/internal/view.tsx",
        "src/core/api/internal/legacy.js",
        "src/core/api/internal/style.css",
        "src/core/api/internal/data.json",
        "src/core/api/internal/notes",
        "outside.json",
        "src/core/api/internal/dir/index.ts",
        "src/core/api/public/x.ts",
        "src/core/contracts/b.ts",
        "src/core/domains/ingest/b.ts",
        "node_modules/pkg/index.js",
        "outside.ts",
      ),
      "tsconfig.json": `{ "compilerOptions": { "paths": {
        "@core/*": ["./src/nowhere/*", "./src/core/*"],
        "@core/api/public/*": ["./src/core/contracts/*"],
        "@exact": ["./src/core/api/internal/x.ts"],
        "@lib/*": ["/opt/lib/*"],
        "@mixed/*": ["/opt/lib/*", "./src/core/api/internal/*"]
      } } }`,
    });
  });
  afterAll(() => {
    project.cleanup();
  });

  it.each([
    ["import", 'import { x } from "../core/api/internal/x.js";'],
    ["side-effect import", 'import "../core/api/internal/x.js";'],
    ["import type", 'import type { X } from "../core/api/internal/x.js";'],
    ["export from", 'export { x } from "../core/api/internal/x.js";'],
    ["export star", 'export * from "../core/api/internal/x.js";'],
    ["export type from", 'export type { X } from "../core/api/internal/x.js";'],
    ["dynamic import", 'export const x = import("../core/api/internal/x.js");'],
    ["require", 'export const x = require("../core/api/internal/x.js");'],
    ["import equals require", 'import x = require("../core/api/internal/x.js");'],
    ["export import equals require", 'export import x = require("../core/api/internal/x.js");'],
    ["a .js specifier of a .tsx file", 'import "../core/api/internal/view.js";'],
    ["an extensionless specifier", 'import "../core/api/internal/x";'],
    ["a specifier naming the .ts file", 'import "../core/api/internal/x.ts";'],
    ["a JavaScript target", 'import "../core/api/internal/legacy.js";'],
    ["a directory with an index file", 'import "../core/api/internal/dir";'],
    ["a directory with a trailing slash", 'import "../core/api/internal/dir/";'],
    ["an alias, past a target that has no file", 'import "@core/api/internal/x.js";'],
    ["an exact alias", 'import "@exact";'],
    ["an alias, past a target outside the repository", 'import "@mixed/x.js";'],
    ["a JSON module", 'import v from "../core/api/internal/data.json" with { type: "json" };'],
    ["a required JSON module", 'const v = require("../core/api/internal/data.json");'],
    ["a JSON module through an alias", 'import "@core/api/internal/data.json";'],
    ["a stylesheet", 'import "../core/api/internal/style.css";'],
    ["a file without an extension", 'import "../core/api/internal/notes";'],
  ])("reports %s", async (_form, code) => {
    expect(await project.lint("src/mcp/a.ts", `\n${code}\n`)).toEqual([
      { ruleId: "tea-rags/boundaries", message: MCP_TO_API, line: 2 },
    ]);
  });

  it("resolves an alias by its longest prefix", async () => {
    expect(await messagesOf(project.lint("src/mcp/a.ts", 'import "@core/api/public/b.js";'))).toEqual([
      `mcp may not depend on contracts (${SOURCE})`,
    ]);
  });

  it.each([
    ["a bare package", 'import "pkg"; import "node:fs"; import "@scope/pkg";'],
    ["a specifier with no file", 'import "../core/api/internal/missing.js";'],
    ["an asset no layer owns", 'import "../../outside.json";'],
    ["an asset with no file", 'import "../core/api/internal/missing.json";'],
    ["a target no layer owns", 'import "../../outside.js";'],
    ["a path outside the repository", 'import "../../../elsewhere/x.js";'],
    ["an alias that cannot be mapped", 'import "@lib/x.js";'],
    ["computed specifiers", "const p = globalThis.p; import(p); require(p); require(); require(1); other(p);"],
    ["a namespace alias", "namespace B { export const c = 1; } import A = B.c;"],
    ["a local export", "export const a = 1; const b = 2; export { b };"],
    ["a specifier the file system rejects", `import "./\\0"; import "./${"x".repeat(5000)}";`],
  ])("ignores %s", async (_form, code) => {
    expect(await project.lint("src/mcp/a.ts", code)).toEqual([]);
  });

  it("chooses a source candidate over the file a specifier names as written", async () => {
    const policy = layersPolicy(
      { name: "app", paths: ["app/**"], mayDependOn: [] },
      { name: "asset", paths: ["lib/view.css"], mayDependOn: [] },
      { name: "source", paths: ["lib/view.css.ts"], mayDependOn: [] },
    );
    const styled = temporaryLintedProject(policy, emptyFiles("lib/view.css", "lib/view.css.ts"));
    expect(await messagesOf(styled.lint("app/a.ts", 'import "../lib/view.css";'))).toEqual([
      `app may not depend on source (${SOURCE})`,
    ]);
  });

  it("is silent in a file no layer owns", async () => {
    expect(await project.lint("scripts/a.ts", 'import "../src/core/api/internal/x.js";')).toEqual([]);
  });

  it("gives a file two layers match to the first", async () => {
    expect(await messagesOf(project.lint("src/core/api/public/y.ts", 'import "../internal/x.js";'))).toEqual([
      `api-public may not depend on api (${SOURCE})`,
    ]);
  });

  it.each([
    ["import type", 'import type { B } from "../contracts/b.js";', true],
    ["export type", 'export type { B } from "../contracts/b.js";', true],
    ["export type star", 'export type * from "../contracts/b.js";', true],
    ["import type equals require", 'import type B = require("../contracts/b.js");', true],
    ["import equals require", 'import B = require("../contracts/b.js");', false],
    ["only inline type import specifiers", 'import { type B, type C } from "../contracts/b.js";', false],
    ["only inline type export specifiers", 'export { type B } from "../contracts/b.js";', false],
    ["one specifier a value", 'import { type B, c } from "../contracts/b.js";', false],
    ["a default beside a type", 'import d, { type B } from "../contracts/b.js";', false],
    ["no specifiers", 'import {} from "../contracts/b.js";', false],
    ["export star", 'export * from "../contracts/b.js";', false],
    ["a dynamic import", 'void import("../contracts/b.js");', false],
  ])("judges %s under a type-only permission", async (_form, code, isTypeOnly) => {
    expect(await messagesOf(project.lint("src/core/primitives/a.ts", code))).toEqual(
      isTypeOnly
        ? []
        : [
            `primitives may depend on contracts only through type imports - use "import type" or "export type" (${SOURCE})`,
          ],
    );
  });

  it("names both slices of an isolated layer", async () => {
    const messages = project.lint("src/core/domains/explore/a.ts", 'import "../ingest/b.js";');
    expect(await messagesOf(messages)).toEqual([
      `domains is isolated: slice "explore" may not depend on slice "ingest" (${SOURCE})`,
    ]);
  });

  it("works with ESLint's own parser", async () => {
    expect(
      await messagesOf(
        project.lint(
          "src/mcp/a.js",
          'import x from "../core/api/internal/x.js"; export * from "../core/api/public/x.js"; export { x };',
        ),
      ),
    ).toEqual([MCP_TO_API]);
  });

  it("does not throw on TypeScript-only syntax", async () => {
    const code = [
      'import fs = require("../core/api/internal/x.js");',
      "import Alias = fs.Sub;",
      'export type T = import("../core/api/internal/x.js").X;',
      'declare module "x" { export {}; }',
      "export = Alias;",
    ].join("\n");
    // The first line is the only import of a file among them.
    expect(await project.lint("src/mcp/a.ts", code)).toEqual([
      { ruleId: "tea-rags/boundaries", message: MCP_TO_API, line: 1 },
    ]);
  });

  it("keeps the generated file itself out of the project's lint run", async () => {
    const eslint = new ESLint({ cwd: project.root });
    expect(await eslint.isPathIgnored(join(project.root, ".tea-rags/generated/boundaries.eslint.mjs"))).toBe(true);
  });

  it("reads a filename written with backslashes", async () => {
    const url = pathToFileURL(join(project.root, ".tea-rags/generated/boundaries.eslint.mjs")).href;
    const { default: boundaries } = (await import(/* @vite-ignore */ url)) as { default: Linter.Config[] };
    const filename = join(project.root, "src/mcp/a.ts").replaceAll("/", "\\");
    const messages = new Linter({ cwd: "/" }).verify(
      'import "../core/api/internal/x.js";',
      [{ files: ["**/*.ts"], languageOptions: { parser: typescriptParser } }, ...boundaries],
      { filename },
    );
    expect(messages.map(({ message }) => message)).toEqual([MCP_TO_API]);
  });
});

describe("the generated ESLint rule in other projects", () => {
  it("works when the project is reached through a symbolic link", async () => {
    const outer = createTemporaryBoundaryProject([]);
    temporaryProjects.push(outer);
    const project = createLintedProject(PROJECT_BOUNDARY_POLICY, emptyFiles("src/core/api/internal/x.ts"));
    mkdirSync(join(outer.root, "real"));
    renameSync(project.root, join(outer.root, "real/project"));
    symlinkSync(join(outer.root, "real/project"), join(outer.root, "link"));

    const root = join(outer.root, "link");
    const [result] = await new ESLint({ cwd: root }).lintText('import "../core/api/internal/x.js";', {
      filePath: join(root, "src/mcp/unsaved.ts"),
    });
    expect(result.messages.map(({ message }) => message)).toEqual([MCP_TO_API]);
  });

  it("owns a file a catch-all alias finds behind a leading slash", async () => {
    const project = temporaryLintedProject(PROJECT_BOUNDARY_POLICY, {
      ...emptyFiles("src/core/api/internal/x.ts"),
      "tsconfig.json": `{ "compilerOptions": { "paths": { "*": ["./*"] } } }`,
    });
    const code = 'import "/src/core/api/internal/x.js";';
    expect(await messagesOf(project.lint("src/mcp/a.ts", code))).toEqual([MCP_TO_API]);
  });

  it.each([
    ["an ESM", "eslint.config.mjs", /^(?:import|export) /],
    ["a CommonJS", "eslint.config.cjs", /^module\.exports /],
  ])("loads from %s config written as the wiring hint says", async (_kind, configPath, hintLine) => {
    const { files, wiringHint } = renderEslintBoundaries(PROJECT_BOUNDARY_POLICY, { pathAliases: [], configFiles: [] });
    const config = wiringHint
      .split("\n")
      .filter((line) => hintLine.test(line))
      .join("\n");
    const project = createTemporaryBoundaryProject([
      { relPath: configPath, content: config },
      { relPath: "src/core/api/internal/x.js", content: "" },
    ]);
    temporaryProjects.push(project);
    project.writeFiles(files);

    const [result] = await new ESLint({ cwd: project.root }).lintText('import "../core/api/internal/x.js";', {
      filePath: join(project.root, "src/mcp/a.js"),
    });
    expect(result.messages.map(({ message }) => message)).toEqual([MCP_TO_API]);
  });

  it("reports nothing when the policy has no rule sets", async () => {
    const project = temporaryLintedProject({ ruleSets: [] }, emptyFiles("b/x.ts"));
    expect(await project.lint("a/x.ts", 'import "../b/x.js";')).toEqual([]);
  });

  it("names the files beside the slices of an isolated layer", async () => {
    const sliced = temporaryLintedProject(
      layersPolicy({ name: "features", paths: ["features/*/**", "features/**"], isolated: true, mayDependOn: [] }),
      emptyFiles("features/cart/a.ts", "features/shared.ts"),
    );
    expect(await messagesOf(sliced.lint("features/shared.ts", 'import "./cart/a.js";'))).toEqual([
      `features is isolated: a file outside its slices may not depend on slice "cart" (${SOURCE})`,
    ]);
    expect(await messagesOf(sliced.lint("features/cart/b.ts", 'import "../shared.js";'))).toEqual([
      `features is isolated: slice "cart" may not depend on a file outside its slices (${SOURCE})`,
    ]);
  });

  it("carries hostile policy text as data", async () => {
    const templateSyntax = (text: string): string => `$\{${text}}`;
    const hostile = `a"'\`${templateSyntax("process.exit(1)")}\\ </script> */ {{targetLayer}} $& \u2028\u2029\n`;
    const directory = `src/\`${templateSyntax("a")}'"`;
    const policy: BoundaryPolicy = {
      ruleSets: [
        {
          source: hostile,
          layers: [
            { name: hostile, paths: [`${directory}/**`], mayDependOn: [] },
            { name: "b", paths: ["src/b/**"], mayDependOn: [] },
          ],
          exceptions: [{ from: `${directory}/\u2028\\\\/**`, to: "src/b/**", reason: hostile }],
        },
      ],
    };
    const project = temporaryLintedProject(policy, emptyFiles("src/b/x.ts"));
    const [{ content }] = renderEslintBoundaries(policy, { pathAliases: [], configFiles: [] }).files;
    expect(content).not.toMatch(/[\u2028\u2029]|<\/script>/);
    // The glob grammar reads a brace group of one, `{a}`, as `a`.
    expect(await messagesOf(project.lint("src/`$a'\"/a.ts", 'import "../b/x.js";'))).toEqual([
      `${hostile} may not depend on b (${hostile})`,
    ]);
  });
});

/** An adapter may not import a domain, so the rule carries its own copy of the mapper's table. */
describe("agreement with the TypeScript import mapper", () => {
  const { sourceExtensionCandidates, extensionlessCandidates, directoryModuleStem } = TS_SOURCE_PATH_RULES;
  const rows = [
    ...sourceExtensionCandidates.map(({ suffix, extensions }) => ({
      suffix,
      fileNames: extensions.map((extension) => `x${extension}`),
    })),
    {
      suffix: "",
      fileNames: [
        ...extensionlessCandidates.map((extension) => `x${extension}`),
        ...extensionlessCandidates.map((extension) => `x/${directoryModuleStem}${extension}`),
      ],
    },
  ];

  it.each(rows)('tries the files behind "x$suffix" in the same order', async ({ suffix, fileNames }) => {
    // One layer per candidate, so the message says which file was chosen.
    const policy = layersPolicy(
      { name: "app", paths: ["app/**"], mayDependOn: [] },
      ...fileNames.map((fileName) => ({ name: fileName, paths: [`lib/*/${fileName}`], mayDependOn: [] })),
    );
    // Directory `n` lacks the first `n` candidates.
    const project = temporaryLintedProject(
      policy,
      emptyFiles(...fileNames.flatMap((_, n) => fileNames.slice(n).map((fileName) => `lib/${n}/${fileName}`))),
    );
    const code = fileNames.map((_, n) => `import "../lib/${n}/x${suffix}";`).join("\n");
    expect(await messagesOf(project.lint("app/a.ts", code))).toEqual(
      fileNames.map((fileName) => `app may not depend on ${fileName} (${SOURCE})`),
    );
  });
});

describe("parity with the policy's own judgement", () => {
  const policies = {
    project: PROJECT_BOUNDARY_POLICY,
    domain: DOMAIN_BOUNDARY_POLICY,
    "route group": ROUTE_GROUP_BOUNDARY_POLICY,
  };

  function expectedMessageStart(verdict: BoundaryEdgeVerdict): string[] {
    if (verdict.kind !== "forbidden") return [];
    const { breach, sourceLayer, targetLayer } = verdict;
    if (breach === "isolation") return [`${sourceLayer} is isolated: `];
    return breach === "forbidden"
      ? [`${sourceLayer} may not depend on ${targetLayer} `]
      : [`${sourceLayer} may depend on ${targetLayer} only through type imports `];
  }

  it("covers every policy of the shared table", () => {
    const covered = new Set<BoundaryPolicy>(Object.values(policies));
    expect(BOUNDARY_POLICY_CASES.filter(({ policy }) => !covered.has(policy))).toEqual([]);
  });

  describe.each(Object.entries(policies))("%s policy", (_name, policy) => {
    const { judge } = compileBoundaryPolicy(policy);
    let project: LintedProject;

    beforeAll(() => {
      project = createLintedProject(
        policy,
        emptyFiles(...BOUNDARY_POLICY_CASES.flatMap(({ edge }) => [edge.source, edge.target])),
      );
    });
    afterAll(() => {
      project.cleanup();
    });

    // An import statement always says whether it is type-only, so every edge is asked both ways.
    it.each(
      BOUNDARY_POLICY_CASES.flatMap(({ name, edge }) =>
        [true, false].map((typeOnly) => ({ name, edge: { ...edge, typeOnly } })),
      ),
    )("$name (type-only: $edge.typeOnly)", async ({ edge }) => {
      const specifier = `${"../".repeat(edge.source.split("/").length - 1)}${edge.target}`;
      const messages = await messagesOf(
        project.lint(edge.source, `import ${edge.typeOnly ? "type " : ""}{ x } from "${specifier}";`),
      );
      const verdict = judge(edge);
      expect(messages).toEqual(expectedMessageStart(verdict).map((start) => expect.stringContaining(start) as string));
      if (verdict.kind === "forbidden") expect(messages[0].endsWith(` (${verdict.ruleSource})`)).toBe(true);
    });
  });
});

describe("the generated ESLint rule over per-domain files", () => {
  it("reports an edge only the domain file forbids", async () => {
    const declared = createTemporaryBoundaryProject([
      {
        relPath: SOURCE,
        content: 'version: 1\nlayers:\n  domains:\n    paths: ["src/core/domains/**"]\n    mayDependOn: []\n',
      },
      {
        relPath: ".tea-rags/boundaries/explore.yml",
        content: [
          "version: 1",
          "root: src/core/domains/explore",
          "layers:",
          '  strategies: { paths: ["src/core/domains/explore/strategies/**"], mayDependOn: [] }',
          '  rerank: { paths: ["src/core/domains/explore/rerank/**"], mayDependOn: [] }',
        ].join("\n"),
      },
    ]);
    temporaryProjects.push(declared);
    const policy = new ProjectConfigDir(declared.root).readBoundaries();
    if (policy === undefined) throw new Error("expected a declared policy");
    const project = temporaryLintedProject(policy, emptyFiles("src/core/domains/explore/rerank/x.ts"));

    expect(
      await messagesOf(project.lint("src/core/domains/explore/strategies/a.ts", 'import "../rerank/x.js";')),
    ).toEqual(["strategies may not depend on rerank (.tea-rags/boundaries/explore.yml)"]);
  });
});
