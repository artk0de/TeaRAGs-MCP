/**
 * The `paths` globs of recipes that name no file of the project (bd
 * tea-rags-mcp-hyp8y) — a warning of `recipes validate` and of the index run,
 * never a rejection: a rule may be written before the code it governs.
 */

import { projectHoldsFileMatching } from "../../../adapters/filesystem/project-file-glob.js";
import type { UnmatchedRecipePath } from "../../../types.js";

/** One row per dead glob, by recipe path; undefined when every glob names a file. */
export function unmatchedRecipePathsIn(
  root: string,
  recipes: readonly { relativePath: string; paths: readonly string[] }[],
): UnmatchedRecipePath[] | undefined {
  // Recipes share their areas, so each distinct glob is looked up once.
  const verdicts = new Map<string, boolean>();
  const namesAFile = (glob: string): boolean => {
    const known = verdicts.get(glob);
    if (known !== undefined) return known;
    const verdict = projectHoldsFileMatching(root, glob);
    verdicts.set(glob, verdict);
    return verdict;
  };
  const unmatched = [...recipes]
    .sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1))
    .flatMap(({ relativePath, paths }) =>
      paths.filter((glob) => !namesAFile(glob)).map((glob) => ({ path: relativePath, glob })),
    );
  return unmatched.length > 0 ? unmatched : undefined;
}
