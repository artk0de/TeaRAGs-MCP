/**
 * Where a project keeps its ESLint configs. File names only: nothing here runs
 * project code.
 */

import { existsSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import { join, posix } from "node:path";

import ignore, { type Ignore } from "ignore";

/** In ESLint's own lookup order. */
export const FLAT_CONFIG_FILES: readonly string[] = ["js", "mjs", "cjs", "ts", "mts", "cts"].map(
  (extension) => `eslint.config.${extension}`,
);
const LEGACY_CONFIG_FILES = [
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.yaml",
  ".eslintrc.yml",
  ".eslintrc.json",
  ".eslintrc",
];
const PACKAGE_MANIFEST = "package.json";

/** `packages/web` is two levels down, `apps/group/web` three. */
const MAX_NESTED_DEPTH = 4;
const MAX_NESTED_DIRECTORIES = 500;

/** The legacy config of one directory: an `.eslintrc*` file or `package.json#eslintConfig`. */
export function findLegacyConfig(directory: string): string | undefined {
  const fileName = LEGACY_CONFIG_FILES.find((name) => existsSync(join(directory, name)));
  if (fileName !== undefined) return fileName;
  return hasEslintConfigKey(join(directory, PACKAGE_MANIFEST)) ? PACKAGE_MANIFEST : undefined;
}

function hasEslintConfigKey(manifestPath: string): boolean {
  if (!existsSync(manifestPath)) return false;
  try {
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    return typeof manifest === "object" && manifest !== null && "eslintConfig" in manifest;
  } catch {
    // A manifest that does not parse configures nothing; detection must not fail on it.
    return false;
  }
}

interface IgnoreScope {
  /** The directory of the `.gitignore`, "" for the root. */
  base: string;
  matcher: Ignore;
}

/**
 * The repo-relative configs below the root, shallowest first, as `configIn`
 * names them per directory. Bounded in depth and in directories read;
 * `node_modules`, dot directories, ignored directories and nested repositories
 * are left out.
 */
export function findNestedConfigs(root: string, configIn: (directory: string) => string | undefined): string[] {
  const found: string[] = [];
  const queue: { directory: string; depth: number; scopes: readonly IgnoreScope[] }[] = [
    { directory: "", depth: 0, scopes: [] },
  ];
  // The queue grows while it is read: breadth first.
  for (const { directory, depth, scopes } of queue) {
    if (directory !== "") {
      const fileName = configIn(join(root, directory));
      if (fileName !== undefined) found.push(posix.join(directory, fileName));
    }
    if (depth === MAX_NESTED_DEPTH) continue;
    const innerScopes = [...scopes, ...ignoreScopesOf(root, directory)];
    for (const name of subdirectoryNames(join(root, directory))) {
      if (queue.length > MAX_NESTED_DIRECTORIES) break;
      const child = posix.join(directory, name);
      if (name.startsWith(".") || name === "node_modules" || isIgnored(child, innerScopes)) continue;
      if (existsSync(join(root, child, ".git"))) continue;
      queue.push({ directory: child, depth: depth + 1, scopes: innerScopes });
    }
  }
  return found;
}

function subdirectoryNames(directory: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    // An unreadable directory holds no config ESLint could load either.
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort();
}

function ignoreScopesOf(root: string, base: string): IgnoreScope[] {
  const path = join(root, base, ".gitignore");
  if (!existsSync(path)) return [];
  return [{ base, matcher: ignore().add(readFileSync(path, "utf8")) }];
}

function isIgnored(directory: string, scopes: readonly IgnoreScope[]): boolean {
  return scopes.some(({ base, matcher }) =>
    matcher.ignores(`${base === "" ? directory : posix.relative(base, directory)}/`),
  );
}
