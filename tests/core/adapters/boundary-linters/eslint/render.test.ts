import { afterEach, describe, expect, it } from "vitest";

import { detectEslintConfig } from "../../../../../src/core/adapters/boundary-linters/eslint/detect.js";
import { readEslintRenderFacts } from "../../../../../src/core/adapters/boundary-linters/eslint/render-facts.js";
import {
  ESLINT_BOUNDARIES_FILE,
  renderEslintBoundaries,
} from "../../../../../src/core/adapters/boundary-linters/eslint/render.js";
import type { BoundaryLinterRenderFacts } from "../../../../../src/core/contracts/types/boundary-linter.js";
import type { BoundaryPolicy } from "../../../../../src/core/contracts/types/boundary-policy.js";
import {
  DOMAIN_BOUNDARY_POLICY,
  PROJECT_BOUNDARY_POLICY,
} from "../../../primitives/boundaries/boundary-policy-cases.js";
import { createTemporaryBoundaryProject, type TemporaryBoundaryProject } from "../temporary-boundary-project.js";

const NO_FACTS: BoundaryLinterRenderFacts = { pathAliases: [], configFiles: [] };

const projects: TemporaryBoundaryProject[] = [];

function projectRoot(files: Record<string, string>): string {
  const project = createTemporaryBoundaryProject(
    Object.entries(files).map(([relPath, content]) => ({ relPath, content })),
  );
  projects.push(project);
  return project.root;
}

function contentOf(policy: BoundaryPolicy, facts = NO_FACTS): string {
  return renderEslintBoundaries(policy, facts).files[0].content;
}

function headerHash(content: string): string | undefined {
  return /sha256:([0-9a-f]{64})/.exec(content)?.[1];
}

afterEach(() => {
  for (const project of projects.splice(0)) project.cleanup();
});

describe("detectEslintConfig", () => {
  it.each(["js", "mjs", "cjs", "ts", "mts", "cts"])("supports eslint.config.%s", (extension) => {
    const configPath = `eslint.config.${extension}`;
    expect(detectEslintConfig(projectRoot({ [configPath]: "" }))).toEqual({ state: "supported", configPath });
  });

  it.each([".eslintrc", ".eslintrc.json", ".eslintrc.cjs", ".eslintrc.yml"])("does not support %s", (configPath) => {
    expect(detectEslintConfig(projectRoot({ [configPath]: "{}" }))).toEqual({
      state: "unsupported",
      configPath,
      reason: expect.stringContaining("flat config") as string,
    });
  });

  it("prefers a flat config over a leftover legacy one", () => {
    const root = projectRoot({ ".eslintrc.json": "{}", "eslint.config.js": "" });
    expect(detectEslintConfig(root)).toEqual({ state: "supported", configPath: "eslint.config.js" });
  });

  it("is absent without either", () => {
    expect(detectEslintConfig(projectRoot({ ".eslintignore": "", "package.json": "{}" }))).toEqual({ state: "absent" });
  });
});

describe("readEslintRenderFacts", () => {
  it("has no aliases without a tsconfig", () => {
    expect(readEslintRenderFacts(projectRoot({}))).toEqual(NO_FACTS);
  });

  it("reads JSONC paths and resolves them against baseUrl", () => {
    const root = projectRoot({
      "tsconfig.json": `{
        // comments and trailing commas are legal here
        "compilerOptions": { "baseUrl": "src", "paths": { "@core/*": ["./core/*", "../generated/core/*",], } },
      }`,
    });
    expect(readEslintRenderFacts(root)).toEqual({
      pathAliases: [{ pattern: "@core/*", targets: ["src/core/*", "generated/core/*"] }],
      configFiles: [],
    });
  });

  it("resolves inherited paths against the config that declares them", () => {
    const root = projectRoot({
      "tsconfig.json": `{ "extends": "./config/base.json" }`,
      "config/base.json": `{ "compilerOptions": { "paths": { "@core/*": ["../src/core/*"], "~/*": ["./*"] } } }`,
    });
    expect(readEslintRenderFacts(root).pathAliases).toEqual([
      { pattern: "@core/*", targets: ["src/core/*"] },
      { pattern: "~/*", targets: ["config/*"] },
    ]);
  });

  it("keeps an absolute target outside the repository as written", () => {
    const root = projectRoot({
      "tsconfig.json": `{ "compilerOptions": { "paths": { "@lib/*": ["/opt/lib/*"], "@near/*": ["../near/*"] } } }`,
    });
    expect(readEslintRenderFacts(root).pathAliases).toEqual([
      { pattern: "@lib/*", targets: ["/opt/lib/*"] },
      { pattern: "@near/*", targets: ["../near/*"] },
    ]);
  });

  it("survives a malformed tsconfig", () => {
    expect(readEslintRenderFacts(projectRoot({ "tsconfig.json": "{ nope" }))).toEqual(NO_FACTS);
    const root = projectRoot({ "tsconfig.json": `{ "compilerOptions": { "paths": { "@core/*": "src/*" } } }` });
    expect(readEslintRenderFacts(root).pathAliases).toEqual([{ pattern: "@core/*", targets: [] }]);
  });
});

describe("renderEslintBoundaries", () => {
  it("returns one generated file and the lines that load it", () => {
    const rendering = renderEslintBoundaries(PROJECT_BOUNDARY_POLICY, NO_FACTS);
    expect(rendering.files.map(({ relPath }) => relPath)).toEqual([".tea-rags/generated/boundaries.eslint.mjs"]);
    expect(rendering.inexpressible).toEqual([]);
    expect(rendering.wiringHint).toContain(`from "./${ESLINT_BOUNDARIES_FILE}"`);
  });

  it("starts with a do-not-edit line naming the command and a hash", () => {
    const content = contentOf(PROJECT_BOUNDARY_POLICY);
    expect(content.split("\n")[0]).toMatch(/generated.*tea-rags boundaries sync.*do not edit/i);
    expect(headerHash(content)).toBeDefined();
  });

  it("imports only node: modules", () => {
    const specifiers = [...contentOf(PROJECT_BOUNDARY_POLICY).matchAll(/^import .* from "([^"]+)";$/gm)].map(
      ([, specifier]) => specifier,
    );
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((specifier) => !specifier.startsWith("node:"))).toEqual([]);
  });

  it("gives the same bytes whatever the key order of the policy objects", () => {
    const reordered: BoundaryPolicy = {
      ruleSets: PROJECT_BOUNDARY_POLICY.ruleSets.map(({ source, layers, exceptions }) => ({
        exceptions: exceptions.map(({ from, to, reason }) => ({ reason, to, from })),
        layers: layers.map(({ name, paths, isolated, mayDependOn }) => ({ mayDependOn, isolated, paths, name })),
        source,
      })),
    };
    expect(contentOf(reordered)).toBe(contentOf(PROJECT_BOUNDARY_POLICY));
  });

  it("hashes the policy, reasons included, and the aliases", () => {
    const [ruleSet] = PROJECT_BOUNDARY_POLICY.ruleSets;
    const otherReason: BoundaryPolicy = {
      ruleSets: [
        { ...ruleSet, exceptions: ruleSet.exceptions.map((exception) => ({ ...exception, reason: "other" })) },
      ],
    };
    const alias = { pathAliases: [{ pattern: "@core/*", targets: ["src/core/*"] }], configFiles: [] };
    const hashes = [
      contentOf(PROJECT_BOUNDARY_POLICY),
      contentOf(DOMAIN_BOUNDARY_POLICY),
      contentOf(otherReason),
      contentOf(PROJECT_BOUNDARY_POLICY, alias),
    ].map(headerHash);
    expect(new Set(hashes).size).toBe(4);
  });

  it("states what the wiring does not do by itself", () => {
    const { wiringHint } = renderEslintBoundaries(PROJECT_BOUNDARY_POLICY, NO_FACTS);
    expect(wiringHint).toMatch(/CommonJS.*Node 20\.19\+ or 22\.12\+/);
    expect(wiringHint).toMatch(/TypeScript files.*only if another config entry matches them/);
    expect(wiringHint).toMatch(/\.tea-rags\/generated\/.*formatters.*stale/);
  });

  it("drops only the target it cannot map and keeps the others in order", () => {
    const { files, inexpressible } = renderEslintBoundaries(PROJECT_BOUNDARY_POLICY, {
      pathAliases: [{ pattern: "@lib/*", targets: ["src/b/*", "/opt/lib/*", "src/a/*"] }],
      configFiles: [],
    });
    expect(inexpressible).toEqual([expect.stringMatching(/"@lib\/\*".*"\/opt\/lib\/\*"/)]);
    expect(inexpressible[0]).not.toMatch(/src\/[ab]/);
    expect(files[0].content).toMatch(/"src\/b\/\*",\s*"src\/a\/\*"/);
    expect(files[0].content).not.toContain("/opt/lib");
  });

  it("names every alias it cannot map, and why", () => {
    const { files, inexpressible } = renderEslintBoundaries(PROJECT_BOUNDARY_POLICY, {
      pathAliases: [
        { pattern: "@ok/*", targets: ["src/*"] },
        { pattern: "@lib/*", targets: ["src/lib/*", "/opt/lib/*"] },
        { pattern: "@win/*", targets: ["D:/lib/*"] },
        { pattern: "@a/*/b/*", targets: ["src/*"] },
        { pattern: "@two/*", targets: ["src/*/*"] },
        { pattern: "@none/*", targets: [] },
      ],
      configFiles: [],
    });
    expect(inexpressible).toEqual([
      expect.stringMatching(/"@lib\/\*".*"\/opt\/lib\/\*".*outside the repository/),
      expect.stringMatching(/"@win\/\*".*"D:\/lib\/\*".*outside the repository/),
      expect.stringMatching(/"@a\/\*\/b\/\*".*more than one "\*"/),
      expect.stringMatching(/"@two\/\*".*"src\/\*\/\*".*more than one "\*"/),
      expect.stringMatching(/"@none\/\*".*no target/),
    ]);
    // A machine's own absolute path would make the same project render differently elsewhere.
    expect(files[0].content).not.toContain("/opt/lib");
  });
});
