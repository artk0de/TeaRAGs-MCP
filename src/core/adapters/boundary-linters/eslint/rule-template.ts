/**
 * The constant part of the generated ESLint module. It is text, not a function
 * turned into text: compilation or coverage instrumentation would otherwise
 * reach the output. It judges as `compileBoundaryPolicy` does and tries source
 * files as the TypeScript import mapper does; the parity test holds the first,
 * `generated-rule.test.ts` the second. It differs from TeaRAGs in four known
 * ways: a specifier with no file on disk is not reported here; for JavaScript
 * importers this rule also follows aliases and maps `.js` to `.ts`; it judges
 * `import a = require("…")`, which TeaRAGs' graph does not record
 * (bd tea-rags-mcp-dkw5t); and it judges an import of a file that is not a
 * source (a JSON module, a stylesheet), for which the graph has no edge.
 */

export const ESLINT_BOUNDARY_RULE_IMPORTS = `import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";`;

/** Reads the constants `RULE_SETS` and `PATH_ALIASES`, declared before it. */
export const ESLINT_BOUNDARY_RULE_SOURCE = String.raw`
const compiledRuleSets = RULE_SETS.map(({ source, root, layers, exceptions }) => ({
  source,
  root,
  layers: layers.map((layer) => ({
    ...layer,
    globs: layer.globs.map(({ path, slice }) => ({
      path: new RegExp(path),
      slice: slice === undefined ? undefined : new RegExp(slice),
    })),
  })),
  exceptions: exceptions.map(({ from, to }) => ({ from: new RegExp(from), to: new RegExp(to) })),
}));

// --- Paths. Everything below is relative to the repository root and uses "/". ---

const toPosix = (path) => path.replaceAll("\\", "/").replace(/^[a-z]:/, (drive) => drive.toUpperCase());

// This file lives in <root>/.tea-rags/generated/.
const ROOT = toPosix(realpathSync(fileURLToPath(new URL("../../", import.meta.url)))).replace(/\/$/, "") + "/";

/** Resolves symbolic links in the part of the path that exists; an unsaved file has no real path. */
function toRealPath(path) {
  for (let existing = path; ; existing = dirname(existing)) {
    try {
      return toPosix(join(realpathSync(existing), relative(existing, path)));
    } catch {
      if (dirname(existing) === existing) return path;
    }
  }
}

function toRepoPath(filename) {
  const path = toPosix(filename);
  if (!isAbsolute(path)) return undefined;
  if (path.startsWith(ROOT)) return path.slice(ROOT.length);
  const realPath = toRealPath(path);
  return realPath.startsWith(ROOT) ? realPath.slice(ROOT.length) : undefined;
}

function isFile(repoPath) {
  try {
    return statSync(ROOT + repoPath).isFile();
  } catch {
    return false;
  }
}

// --- Import specifiers, resolved as TypeScript does. ---

const SOURCE_EXTENSIONS = [
  [".js", [".ts", ".tsx", ".d.ts", ".js"]],
  [".jsx", [".tsx", ".ts", ".d.ts", ".jsx"]],
  [".mjs", [".mts", ".d.mts", ".mjs"]],
  [".cjs", [".cts", ".d.cts", ".cjs"]],
];
const EXTENSIONLESS = [".ts", ".tsx", ".d.ts", ".js", ".jsx"];

function sourceCandidates(path) {
  const indexFiles = EXTENSIONLESS.map((extension) => posix.join(path, "index" + extension));
  if (path.endsWith("/")) return indexFiles;
  if (/\.[mc]?ts$|\.tsx$/.test(path)) return [path];
  if (path.endsWith(".json")) return [];
  const written = SOURCE_EXTENSIONS.find(([suffix]) => path.endsWith(suffix));
  if (written === undefined) return [...EXTENSIONLESS.map((extension) => path + extension), ...indexFiles];
  const [suffix, extensions] = written;
  return extensions.map((extension) => path.slice(0, -suffix.length) + extension);
}

function aliasedPaths(specifier) {
  let best;
  for (const { pattern, targets } of PATH_ALIASES) {
    if (pattern === specifier) return targets;
    const star = pattern.indexOf("*");
    if (star === -1) continue;
    const suffix = pattern.slice(star + 1);
    if (specifier.length < star + suffix.length) continue;
    if (!specifier.startsWith(pattern.slice(0, star)) || !specifier.endsWith(suffix)) continue;
    if (best !== undefined && star <= best.star) continue;
    best = { star, targets, captured: specifier.slice(star, specifier.length - suffix.length) };
  }
  if (best === undefined) return [];
  // Joined to ".", so a specifier captured with a leading slash stays relative to the root.
  return best.targets.map((target) => posix.join(".", target.replace("*", () => best.captured)));
}

/**
 * The repository file a specifier names, of any kind; undefined for packages and missing files.
 * A source candidate wins over the path as written.
 */
function resolveSpecifier(specifier, importer) {
  let paths;
  if (/^\.\.?(?:\/|$)/.test(specifier)) {
    const path = posix.join(posix.dirname(importer), specifier);
    // "." and ".." name a directory, never a file beside it.
    paths = [/(?:^|\/)\.\.?$/.test(specifier) ? path + "/" : path];
  } else {
    paths = aliasedPaths(specifier);
  }
  for (const path of paths) {
    const file = sourceCandidates(path).find(isFile) ?? (isFile(path) ? path : undefined);
    if (file !== undefined) return file.startsWith("../") ? undefined : file;
  }
  return undefined;
}

// --- The policy. ---

function findMembership(layers, path) {
  for (const layer of layers) {
    const glob = layer.globs.find((candidate) => candidate.path.test(path));
    // The first declared layer owns the file.
    if (glob !== undefined) return { layer, slice: glob.slice?.exec(path)?.[1] };
  }
  return undefined;
}

const describeSlice = (slice) => (slice === undefined ? "a file outside its slices" : 'slice "' + slice + '"');

function findBreach({ source: ruleSource, root, layers, exceptions }, importer, target, typeOnly) {
  if (root !== undefined && !(importer.startsWith(root + "/") && target.startsWith(root + "/"))) return undefined;
  const from = findMembership(layers, importer);
  const to = findMembership(layers, target);
  if (from === undefined || to === undefined) return undefined;

  let messageId;
  if (from.layer === to.layer) {
    if (from.slice === to.slice) return undefined;
    messageId = "isolation";
  } else {
    const permissions = from.layer.mayDependOn.filter(({ layer }) => layer === to.layer.name);
    if (permissions.length === 0) messageId = "forbidden";
    else if (typeOnly || permissions.some((permission) => !permission.typeOnly)) return undefined;
    else messageId = "typeOnlyBreach";
  }
  if (exceptions.some((exception) => exception.from.test(importer) && exception.to.test(target))) return undefined;
  return {
    messageId,
    data: {
      sourceLayer: from.layer.name,
      targetLayer: to.layer.name,
      sourceSlice: describeSlice(from.slice),
      targetSlice: describeSlice(to.slice),
      ruleSource,
    },
  };
}

// --- The rule. ---

const boundariesRule = {
  meta: {
    type: "problem",
    docs: { description: "Enforce the layer boundaries declared for this repository" },
    schema: [],
    messages: {
      forbidden: "{{sourceLayer}} may not depend on {{targetLayer}} ({{ruleSource}})",
      isolation: "{{sourceLayer}} is isolated: {{sourceSlice}} may not depend on {{targetSlice}} ({{ruleSource}})",
      typeOnlyBreach:
        '{{sourceLayer}} may depend on {{targetLayer}} only through type imports - use "import type" or "export type" ({{ruleSource}})',
    },
  },
  create(context) {
    const importer = toRepoPath(context.filename);
    if (importer === undefined) return {};
    const ruleSets = compiledRuleSets.filter(({ layers }) => findMembership(layers, importer) !== undefined);
    if (ruleSets.length === 0) return {};

    function check(node, typeOnly) {
      if (node?.type !== "Literal" || typeof node.value !== "string") return;
      const target = resolveSpecifier(node.value, importer);
      if (target === undefined) return;
      for (const ruleSet of ruleSets) {
        const breach = findBreach(ruleSet, importer, target, typeOnly);
        if (breach !== undefined) {
          context.report({ node, ...breach });
          return;
        }
      }
    }

    return {
      // Only the statement form is type-only: "import { type A }" still loads the module.
      ImportDeclaration: (node) => check(node.source, node.importKind === "type"),
      ExportNamedDeclaration: (node) => check(node.source, node.exportKind === "type"),
      ExportAllDeclaration: (node) => check(node.source, node.exportKind === "type"),
      ImportExpression: (node) => check(node.source, false),
      // "import A = B.C" names a namespace and has no "expression": nothing is loaded.
      TSImportEqualsDeclaration: (node) => check(node.moduleReference.expression, node.importKind === "type"),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") check(node.arguments[0], false);
      },
    };
  },
};

export default [
  // The project's own rules and parser settings do not apply to this file.
  { name: "tea-rags/generated", ignores: [".tea-rags/generated/**"] },
  {
    name: "tea-rags/boundaries",
    plugins: { "tea-rags": { rules: { boundaries: boundariesRule } } },
    rules: { "tea-rags/boundaries": "error" },
  },
];
`;
