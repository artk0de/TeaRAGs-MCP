/**
 * A declared boundary policy as an ESLint flat-config module. The module is
 * committed into projects that may not have TeaRAGs, so the policy is embedded
 * with its globs already compiled. The policy text is untrusted: it reaches the
 * module only through {@link toJsonSource}.
 */

import { createHash } from "node:crypto";
import { posix } from "node:path";

import type { BoundaryLinterRenderFacts, BoundaryLinterRendering } from "../../../contracts/types/boundary-linter.js";
import type { BoundaryPermission, BoundaryPolicy, BoundaryRuleSet } from "../../../contracts/types/boundary-policy.js";
import { boundaryGlobPattern, boundarySlicePattern } from "../../../primitives/boundaries/index.js";
import { ESLINT_BOUNDARY_RULE_IMPORTS, ESLINT_BOUNDARY_RULE_SOURCE } from "./rule-template.js";

export const ESLINT_BOUNDARIES_FILE = ".tea-rags/generated/boundaries.eslint.mjs";

type BoundaryPathAlias = BoundaryLinterRenderFacts["pathAliases"][number];

/** The shape {@link ESLINT_BOUNDARY_RULE_SOURCE} reads as `RULE_SETS`; patterns are RegExp sources. */
interface EmbeddedBoundaryRuleSet {
  source: string;
  root?: string;
  layers: readonly {
    name: string;
    globs: readonly { path: string; slice?: string }[];
    mayDependOn: readonly BoundaryPermission[];
  }[];
  exceptions: readonly { from: string; to: string }[];
}

export function renderEslintBoundaries(
  policy: BoundaryPolicy,
  facts: BoundaryLinterRenderFacts,
): BoundaryLinterRendering {
  const inexpressible: string[] = [];
  const pathAliases = facts.pathAliases.map(({ pattern, targets }): BoundaryPathAlias => {
    const obstacle = aliasObstacle(pattern, targets);
    if (obstacle !== undefined) {
      inexpressible.push(`path alias "${pattern}": ${obstacle}; imports through it are not checked`);
      // Still embedded, so a broader alias does not claim its imports.
      return { pattern, targets: [] };
    }
    const followed = targets.filter((target) => {
      const reason = targetObstacle(target);
      if (reason === undefined) return true;
      inexpressible.push(`path alias "${pattern}": target "${target}" ${reason}; imports are not resolved through it`);
      return false;
    });
    return { pattern, targets: followed };
  });

  return {
    files: [{ relPath: ESLINT_BOUNDARIES_FILE, content: renderModule(policy, pathAliases) }],
    inexpressible,
    wiringHint: renderWiringHint(facts.linterConfigPaths ?? []),
  };
}

const NODE_REQUIRE_NOTE = "needs Node 20.19+ or 22.12+, which can require an ES module";

/** Every import path is relative to the config file that holds it. */
function renderWiringHint(configPaths: readonly string[]): string {
  const hasNestedConfig = configPaths.some((configPath) => configPath.includes("/"));
  const loading = hasNestedConfig ? nestedWiringLines(configPaths) : rootWiringLines(configPaths[0]);
  return [
    ...loading,
    "TypeScript files are checked only if another config entry matches them.",
    "Exclude .tea-rags/generated/ from formatters: reformatting the file makes it stale.",
  ].join("\n");
}

function rootWiringLines(configPath: string | undefined): string[] {
  return [
    `In ${configPath ?? "the ESLint flat config"}, import the generated rules and spread them last in the exported array:`,
    `import boundaries from "./${ESLINT_BOUNDARIES_FILE}";`,
    "export default [/* existing entries */ ...boundaries];",
    `In a CommonJS config instead (${NODE_REQUIRE_NOTE}):`,
    `module.exports = [/* existing entries */ ...require("./${ESLINT_BOUNDARIES_FILE}").default];`,
  ];
}

function nestedWiringLines(configPaths: readonly string[]): string[] {
  return [
    "In each ESLint config used for files a layer owns, load the generated rules last. The path differs by config:",
    ...configPaths.map((configPath) => {
      const relative = posix.relative(posix.dirname(configPath), ESLINT_BOUNDARIES_FILE);
      const specifier = configPath.includes("/") ? relative : `./${relative}`;
      const esm = `import boundaries from "${specifier}";`;
      const commonJs = `module.exports = [/* existing entries */ ...require("${specifier}").default];`;
      if (/\.c[jt]s$/.test(configPath)) return `${configPath}: ${commonJs}`;
      if (/\.m[jt]s$/.test(configPath)) return `${configPath}: ${esm}`;
      return `${configPath}: ${esm} (CommonJS: ${commonJs})`;
    }),
    `An ES module config exports [/* existing entries */ ...boundaries]; a CommonJS one ${NODE_REQUIRE_NOTE}.`,
  ];
}

/** Why the rule cannot follow an alias at all; `undefined` when it can. */
function aliasObstacle(pattern: string, targets: readonly string[]): string | undefined {
  if (hasSeveralWildcards(pattern)) return 'the pattern has more than one "*"';
  return targets.length === 0 ? "it has no target" : undefined;
}

/** Why the rule cannot follow one target of an alias; `undefined` when it can. */
function targetObstacle(target: string): string | undefined {
  if (hasSeveralWildcards(target)) return 'has more than one "*"';
  return /^(?:\/|[A-Za-z]:)/.test(target) ? "is an absolute path outside the repository" : undefined;
}

function hasSeveralWildcards(text: string): boolean {
  return text.split("*").length > 2;
}

function renderModule(policy: BoundaryPolicy, pathAliases: readonly BoundaryPathAlias[]): string {
  return [
    "// Generated by `tea-rags boundaries sync` from the declared boundaries. Do not edit.",
    `// sha256:${hashRenderInput(policy, pathAliases)}`,
    "/* eslint-disable */",
    ESLINT_BOUNDARY_RULE_IMPORTS,
    "",
    `const RULE_SETS = ${toJsonSource(policy.ruleSets.map(embedRuleSet))};`,
    "",
    `const PATH_ALIASES = ${toJsonSource(pathAliases)};`,
    ESLINT_BOUNDARY_RULE_SOURCE,
  ].join("\n");
}

function embedRuleSet({ source, root, layers, exceptions }: BoundaryRuleSet): EmbeddedBoundaryRuleSet {
  return {
    source,
    root,
    layers: layers.map(({ name, paths, isolated, mayDependOn }) => ({
      name,
      globs: paths.map((glob) => ({
        path: boundaryGlobPattern(glob),
        slice: isolated ? boundarySlicePattern(glob) : undefined,
      })),
      mayDependOn: mayDependOn.map(({ layer, typeOnly }) => ({ layer, typeOnly })),
    })),
    exceptions: exceptions.map(({ from, to }) => ({ from: boundaryGlobPattern(from), to: boundaryGlobPattern(to) })),
  };
}

/** Every field is named, so key order in the caller's objects does not reach the hash. */
function hashRenderInput(policy: BoundaryPolicy, pathAliases: readonly BoundaryPathAlias[]): string {
  const ruleSets = policy.ruleSets.map(({ source, root, layers, exceptions }) => ({
    source,
    root,
    layers: layers.map(({ name, paths, isolated, mayDependOn }) => ({
      name,
      paths,
      isolated,
      mayDependOn: mayDependOn.map(({ layer, typeOnly }) => ({ layer, typeOnly })),
    })),
    exceptions: exceptions.map(({ from, to, reason }) => ({ from, to, reason })),
  }));
  return createHash("sha256").update(JSON.stringify({ ruleSets, pathAliases })).digest("hex");
}

/** JSON that is also safe inside JavaScript source and an HTML script element. */
function toJsonSource(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(
    /[<\u2028\u2029]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
