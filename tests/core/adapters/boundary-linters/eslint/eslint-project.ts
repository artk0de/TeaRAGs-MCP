import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createTemporaryBoundaryProject, type TemporaryBoundaryProject } from "../temporary-boundary-project.js";

const ESLINT_PACKAGE = dirname(fileURLToPath(import.meta.resolve("eslint/package.json")));

/** Import lines for a project config; the packages are this repository's own. */
export const PARSER_IMPORT = `import * as parser from ${JSON.stringify(import.meta.resolve("@typescript-eslint/parser"))};`;
export const TYPESCRIPT_ESLINT_IMPORT = `import tseslint from ${JSON.stringify(import.meta.resolve("typescript-eslint"))};`;

/** A project that has ESLint installed, as `node_modules/eslint`. */
export function createEslintProject(files: Record<string, string>): TemporaryBoundaryProject {
  const project = createTemporaryBoundaryProject(
    Object.entries(files).map(([relPath, content]) => ({ relPath, content })),
  );
  mkdirSync(join(project.root, "node_modules"));
  symlinkSync(ESLINT_PACKAGE, join(project.root, "node_modules/eslint"), "dir");
  return project;
}
