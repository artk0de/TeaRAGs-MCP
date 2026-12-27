/**
 * The project's own ESLint. Loading it executes the project's config, which is
 * arbitrary code: only `verify` and `importRules` may, and only an explicit CLI
 * command calls those. MCP calls and indexing never reach this module.
 */

import { existsSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";

import { ProjectEslintMissingError, ProjectEslintUnsupportedError } from "../errors.js";
import { SCRIPT_EXTENSIONS } from "./script-files.js";

/** What this adapter reads of a resolved config; `[severity, ...options]` per rule. */
export interface ResolvedEslintConfig {
  rules?: Record<string, readonly unknown[]>;
}

export interface ProjectEslint {
  /** Free of symbolic links, as the paths in Node's module errors are. */
  root: string;
  /** Loads a package that the project's ESLint itself depends on. */
  requireOwnDependency: (packageName: string) => unknown;
  /** `undefined` for a file ESLint does not lint. */
  resolveConfig: (relPath: string) => Promise<ResolvedEslintConfig | undefined>;
  /**
   * For a script file that `resolveConfig` answered `undefined` for: whether it
   * goes unlinted for want of a config entry, not because it is ignored.
   */
  isUnmatched: (relPath: string) => Promise<boolean>;
  /** The config file that governs a file, repo-relative; `undefined` when this ESLint cannot tell. */
  findConfigPath: (relPath: string) => Promise<string | undefined>;
}

/**
 * What this adapter calls of the project's ESLint. Not imported from `eslint`,
 * a development dependency here that the published types must not need.
 */
interface EslintInstance {
  calculateConfigForFile: (path: string) => Promise<unknown>;
  /** Not every supported version has it. */
  findConfigFile?: (path: string) => Promise<string | undefined>;
}
type EslintConstructor = new (options: { cwd: string; overrideConfig?: { files: string[] } }) => EslintInstance;

/** A config entry for every script file, which leaves only the ignored ones without a config. */
const EVERY_SCRIPT_FILE = { files: [`**/*.{${SCRIPT_EXTENSIONS.join(",")}}`] };
/** The first version with `loadESLint`; older ones read `.eslintrc` files unless told otherwise. */
const MINIMAL_ESLINT_VERSION = "8.57.0";
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git", ".tea-rags"]);

export async function loadProjectEslint(projectRoot: string): Promise<ProjectEslint> {
  const root = realpathSync(projectRoot);
  const requireFromRoot = createRequire(join(root, "package.json"));
  let entryPoint: string;
  try {
    entryPoint = requireFromRoot.resolve("eslint");
  } catch (error) {
    throw new ProjectEslintMissingError(projectRoot, error instanceof Error ? error : undefined);
  }
  const { version } = requireFromRoot("eslint/package.json") as { version: string };
  if (version.localeCompare(MINIMAL_ESLINT_VERSION, "en", { numeric: true }) < 0) {
    throw new ProjectEslintUnsupportedError(projectRoot, version, MINIMAL_ESLINT_VERSION);
  }
  // ESLint 8.57 exports the flat-config class only through `loadESLint`.
  const api = requireFromRoot(entryPoint) as {
    ESLint: EslintConstructor;
    loadESLint?: (options: { useFlatConfig: true }) => Promise<EslintConstructor>;
  };
  const FlatEslint = (await api.loadESLint?.({ useFlatConfig: true })) ?? api.ESLint;
  const eslint = new FlatEslint({ cwd: root });
  let everyScriptEslint: EslintInstance | undefined;

  return {
    root,
    requireOwnDependency: createRequire(entryPoint),
    resolveConfig: async (relPath) =>
      (await eslint.calculateConfigForFile(join(root, relPath))) as ResolvedEslintConfig | undefined,
    isUnmatched: async (relPath) => {
      everyScriptEslint ??= new FlatEslint({ cwd: root, overrideConfig: EVERY_SCRIPT_FILE });
      try {
        return (await everyScriptEslint.calculateConfigForFile(join(root, relPath))) !== undefined;
      } catch {
        // ESLint validates only a config it has found; the project's loading errors surface in `resolveConfig`.
        return true;
      }
    },
    findConfigPath: async (relPath) => {
      const path = await eslint.findConfigFile?.(join(root, relPath));
      return path === undefined ? undefined : toPosix(relative(root, path));
    },
  };
}

/** The project's files, repo-relative and sorted; nested repositories and worktrees are not its own. */
export function listProjectFiles(root: string, directory = ""): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true })
    .flatMap((entry) => {
      const relPath = directory === "" ? entry.name : `${directory}/${entry.name}`;
      if (entry.isFile()) return [relPath];
      const isOwnDirectory =
        entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name) && !existsSync(join(root, relPath, ".git"));
      return isOwnDirectory ? listProjectFiles(root, relPath) : [];
    })
    .sort();
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}
