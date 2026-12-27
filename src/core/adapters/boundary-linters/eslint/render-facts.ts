/**
 * The `tsconfig.json` aliases the generated rule resolves imports with. The
 * file is parsed by the compiler's own reader, which knows JSONC and `extends`;
 * nothing in the project is executed.
 */

import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type ts from "typescript";

import type { BoundaryFileOwnership, BoundaryLinterRenderFacts } from "../../../contracts/types/boundary-linter.js";
import { findEslintFlatConfigs } from "./detect.js";

export function readEslintRenderFacts(root: string, ownsFile?: BoundaryFileOwnership): BoundaryLinterRenderFacts {
  const linterConfigPaths = findEslintFlatConfigs(root, ownsFile);
  return {
    pathAliases: readTsConfigPathAliases(root),
    configFiles: [],
    ...(linterConfigPaths.length > 0 ? { linterConfigPaths } : {}),
  };
}

function readTsConfigPathAliases(root: string): BoundaryLinterRenderFacts["pathAliases"] {
  const configPath = join(root, "tsconfig.json");
  if (!isFile(configPath)) return [];

  // Loaded on demand: the compiler is slow to load and most callers never get here.
  const compiler = createRequire(import.meta.url)("typescript") as typeof ts;
  // A syntax error still yields the part that parsed; the project's own tsc reports the error.
  const { config } = compiler.readConfigFile(configPath, readFileOrUndefined) as { config?: unknown };
  const { options } = compiler.parseJsonConfigFileContent(
    config ?? {},
    {
      useCaseSensitiveFileNames: true,
      // Only the options are wanted, so `include` is not expanded.
      readDirectory: () => [],
      fileExists: isFile,
      readFile: readFileOrUndefined,
    },
    root,
    undefined,
    configPath,
  );

  // The compiler's own rule: `baseUrl`, else the directory of the config that declares `paths`.
  const declaringDirectory = typeof options.pathsBasePath === "string" ? options.pathsBasePath : dirname(configPath);
  const base = options.baseUrl ?? declaringDirectory;
  const declaredPaths: Record<string, unknown> = options.paths ?? {};
  return Object.entries(declaredPaths).map(([pattern, targets]) => ({
    pattern,
    targets: (Array.isArray(targets) ? targets : [])
      .filter((target) => typeof target === "string")
      .map((target) => toRepoTarget(root, base, target)),
  }));
}

/** An absolute target outside the root stays absolute: relative to the root it would vary by checkout. */
function toRepoTarget(root: string, base: string, target: string): string {
  const repoTarget = relative(root, resolve(base, target));
  const isOutside = isAbsolute(repoTarget) || repoTarget.split(sep)[0] === "..";
  return (isOutside && isAbsolute(target) ? target : repoTarget).split(sep).join("/");
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function readFileOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}
