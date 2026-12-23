/**
 * Whether a project-relative glob names any file on disk (bd
 * tea-rags-mcp-hyp8y). Read from the disk and not from an index: a glob over
 * files no index admits still names files of the project.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import {
  compilePathPatternMatcher,
  pathPatternLiteralPrefix,
  type PathPatternMatcher,
} from "../../primitives/paths/index.js";

const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([".git", "node_modules"]);

/**
 * Walks from the glob's literal directory and stops at the first file. `.git`,
 * `node_modules` and a checkout nested in the project hold none of its files. An
 * exclusion (`!glob`) is judged by the files it carves out.
 */
export function projectHoldsFileMatching(root: string, glob: string): boolean {
  const body = glob.replace(/^!/, "").replace(/^\/+/, "");
  const isMatch = compilePathPatternMatcher(body) ?? (() => true);
  // An escape makes the rest of the prefix differ from the name on disk.
  const [literal] = pathPatternLiteralPrefix(body).split("\\");
  return holdsMatch(root, literal.split("/").slice(0, -1).join("/"), isMatch);
}

function holdsMatch(root: string, relativeDir: string, isMatch: PathPatternMatcher): boolean {
  let entries;
  try {
    entries = readdirSync(join(root, relativeDir), { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((entry) => {
    const relativePath = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
    if (!entry.isDirectory()) return isMatch(relativePath);
    if (SKIPPED_DIRECTORIES.has(entry.name) || existsSync(join(root, relativePath, ".git"))) return false;
    return holdsMatch(root, relativePath, isMatch);
  });
}
