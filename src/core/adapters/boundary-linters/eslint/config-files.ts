/**
 * Where a project keeps its ESLint configs. File names only: nothing here runs
 * project code.
 */

import { existsSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import { join, posix } from "node:path";

import ignore, { type Ignore } from "ignore";

import type { BoundaryFileOwnership } from "../../../contracts/types/boundary-linter.js";
import { buildNonProductionPathFilter } from "../../../primitives/paths/index.js";
import { isScriptFile } from "./script-files.js";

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
/** Source files lie deeper than configs do, so the search for a config's owned files reads further. */
const MAX_OWNERSHIP_DIRECTORIES = 5_000;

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
 * `node_modules`, dot directories, ignored directories, nested repositories and
 * non-production paths are left out. With `ownsFile`, so is a config with no
 * owned script file under its directory: it governs nothing declared.
 */
export function findNestedConfigs(
  root: string,
  configIn: (directory: string) => string | undefined,
  ownsFile?: BoundaryFileOwnership,
): string[] {
  const nonProduction = buildNonProductionPathFilter();
  const found: { directory: string; relPath: string }[] = [];
  /** Directories of found configs under which no owned file has been seen yet. */
  const unowned = new Set<string>();
  const isUnderUnowned = (path: string): boolean =>
    [...unowned].some((directory) => path === directory || path.startsWith(`${directory}/`));
  const queue: { directory: string; depth: number; scopes: readonly IgnoreScope[] }[] = [
    { directory: "", depth: 0, scopes: [] },
  ];
  // The queue grows while it is read: breadth first.
  for (const [index, { directory, depth, scopes }] of queue.entries()) {
    if (directory !== "" && depth <= MAX_NESTED_DEPTH && index <= MAX_NESTED_DIRECTORIES) {
      const fileName = configIn(join(root, directory));
      const relPath = fileName === undefined ? undefined : posix.join(directory, fileName);
      if (relPath !== undefined && !nonProduction.ignores(relPath)) {
        found.push({ directory, relPath });
        if (ownsFile !== undefined) unowned.add(directory);
      }
    }
    const entries = entriesOf(join(root, directory));
    if (ownsFile !== undefined && isUnderUnowned(directory)) {
      const holdsOwnedScript = entries.some(
        (entry) => entry.isFile() && isScriptFile(entry.name) && ownsFile(posix.join(directory, entry.name)),
      );
      if (holdsOwnedScript) {
        for (const owned of unowned) {
          if (directory === owned || directory.startsWith(`${owned}/`)) unowned.delete(owned);
        }
      }
    }
    const innerScopes = [...scopes, ...ignoreScopesOf(root, directory)];
    for (const name of subdirectoryNames(entries)) {
      const child = posix.join(directory, name);
      const mayHoldConfig = depth < MAX_NESTED_DEPTH && queue.length <= MAX_NESTED_DIRECTORIES;
      const mayHoldOwnedFile = queue.length <= MAX_OWNERSHIP_DIRECTORIES && isUnderUnowned(child);
      if (!mayHoldConfig && !mayHoldOwnedFile) continue;
      if (name.startsWith(".") || name === "node_modules" || isIgnored(child, innerScopes)) continue;
      if (existsSync(join(root, child, ".git"))) continue;
      queue.push({ directory: child, depth: depth + 1, scopes: innerScopes });
    }
  }
  return found.filter(({ directory }) => !unowned.has(directory)).map(({ relPath }) => relPath);
}

function entriesOf(directory: string): Dirent[] {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch {
    // An unreadable directory holds no config ESLint could load either.
    return [];
  }
}

function subdirectoryNames(entries: readonly Dirent[]): string[] {
  return entries
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort();
}

function ignoreScopesOf(root: string, base: string): IgnoreScope[] {
  try {
    return [{ base, matcher: ignore().add(readFileSync(join(root, base, ".gitignore"), "utf8")) }];
  } catch {
    // Absent, unreadable or a directory: it ignores nothing, and detection must not fail on it.
    return [];
  }
}

function isIgnored(directory: string, scopes: readonly IgnoreScope[]): boolean {
  return scopes.some(({ base, matcher }) =>
    matcher.ignores(`${base === "" ? directory : posix.relative(base, directory)}/`),
  );
}
