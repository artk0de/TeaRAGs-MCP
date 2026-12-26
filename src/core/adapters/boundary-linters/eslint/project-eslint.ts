/**
 * The project's own ESLint. Loading it executes the project's config, which is
 * arbitrary code: only `verify` and `importRules` may, and only an explicit CLI
 * command calls those. MCP calls and indexing never reach this module.
 */

import { existsSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";

import type { ESLint } from "eslint";

import { ProjectEslintMissingError } from "../errors.js";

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
  /** Whether a file goes unlinted for want of a config entry, not because it is ignored. */
  isUnmatched: (relPath: string) => Promise<boolean>;
  /** The config file that governs a file, repo-relative; `undefined` when this ESLint cannot tell. */
  findConfigPath: (relPath: string) => Promise<string | undefined>;
}

/**
 * The files TeaRAGs draws layers from. A project's ESLint may lint others too;
 * which those are, only its config says.
 */
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;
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
  // ESLint 8.57 exports the flat-config class only through `loadESLint`.
  const api = requireFromRoot(entryPoint) as {
    ESLint: typeof ESLint;
    loadESLint?: (options: { useFlatConfig: true }) => Promise<typeof ESLint>;
  };
  const FlatEslint = (await api.loadESLint?.({ useFlatConfig: true })) ?? api.ESLint;
  const eslint: Omit<ESLint, "findConfigFile"> & Partial<Pick<ESLint, "findConfigFile">> = new FlatEslint({
    cwd: root,
  });

  return {
    root,
    requireOwnDependency: createRequire(entryPoint),
    resolveConfig: async (relPath) =>
      (await eslint.calculateConfigForFile(join(root, relPath))) as ResolvedEslintConfig | undefined,
    isUnmatched: async (relPath) => {
      // The public API tells the two cases apart only by this warning's text.
      const [result] = await eslint.lintText("", { filePath: join(root, relPath), warnIgnored: true });
      return result?.messages.some(({ message }) => message.includes("no matching configuration")) ?? false;
    },
    findConfigPath: async (relPath) => {
      const path = await eslint.findConfigFile?.(join(root, relPath));
      return path === undefined ? undefined : toPosix(relative(root, path));
    },
  };
}

export function isScriptFile(relPath: string): boolean {
  return SCRIPT_FILE.test(relPath);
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
