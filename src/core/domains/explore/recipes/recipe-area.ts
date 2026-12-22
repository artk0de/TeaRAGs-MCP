/**
 * The area of a recipe (bd tea-rags-mcp-hyp8y.1.8): which files its `paths`
 * globs govern. A filter, never a ranking boost — `find_recipe`, the tag line
 * and `recipeTriggers` all decide coverage here.
 */

import { expandBraces } from "../../../adapters/qdrant/filters/glob.js";
import { compilePathPatternMatcher } from "../../../primitives/paths/index.js";

const GLOBSTAR = "**";
/** An unescaped glob metacharacter: the segment is a pattern, not a directory name. */
const GLOB_SEGMENT = /(?:^|[^\\])[*?{[(]/;
/** A dot past the first character: `client.ts`, and not `.github`. */
const FILE_EXTENSION = /.\.[^.]*$/;

/**
 * Whether the area covers `relativePath`. A directory is covered when the area
 * holds files at or below it, so `src/core` is covered by `src/core/adapters/**`.
 * Nothing is read from disk: a path is a directory when it ends in a slash or
 * its last segment has no extension. A `!` glob carves files out.
 */
export function recipeCoversPath(paths: readonly string[], relativePath: string): boolean {
  const path = relativePath.replace(/^(?:\.\/+)+/, "").replace(/\/+$/, "");
  const segments = path === "" || path === "." ? [] : path.split("/");
  const isDirectory = relativePath.endsWith("/") || !FILE_EXTENSION.test(segments.at(-1) ?? "");
  const matches = (glob: string): boolean => compilePathPatternMatcher(glob)?.(path) ?? true;

  // A negated glob matches everything it does not name, so a miss is an exclusion.
  if (!paths.filter((glob) => glob.startsWith("!")).every(matches)) return false;
  return paths
    .filter((glob) => !glob.startsWith("!"))
    .some((glob) => matches(glob) || (isDirectory && globReachesBelow(glob, segments)));
}

/**
 * How narrow the area is: the literal directories its widest glob opens with.
 * 0 for a project-wide recipe.
 */
export function recipeAreaDepth(paths: readonly string[]): number {
  const depths = paths
    .filter((glob) => !glob.startsWith("!"))
    .map((glob) => {
      const segments = glob.split("/");
      const firstPattern = segments.findIndex((segment) => GLOB_SEGMENT.test(segment));
      return firstPattern === -1 ? segments.length : firstPattern;
    });
  return depths.length === 0 ? 0 : Math.min(...depths);
}

/**
 * Whether the glob can match a file below the directory: each directory segment
 * satisfies its glob segment. Braces are expanded first, as an alternative may
 * hold slashes.
 */
function globReachesBelow(glob: string, directory: readonly string[]): boolean {
  return expandBraces(glob).some((alternative) => {
    const pattern = alternative.replace(/^\/+/, "").split("/");
    for (const [depth, segment] of directory.entries()) {
      const expected = pattern.at(depth);
      if (expected === GLOBSTAR) return true;
      if (expected === undefined || compilePathPatternMatcher(expected)?.(segment) !== true) return false;
    }
    return pattern.length > directory.length;
  });
}
