import { statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

import { resolveGitCommonDir } from "./common-dir.js";
import { findGitToplevel } from "./repo-git-state.js";

/**
 * The path in the repository's main checkout that `absolutePath` of a linked
 * worktree corresponds to. Undefined when the path is in the main checkout
 * already, in no repository, in a submodule, or in a worktree of a bare
 * repository, which has no main checkout. Filesystem reads only, no git spawn.
 */
export function mainCheckoutCounterpartOf(absolutePath: string): string | undefined {
  const toplevel = findGitToplevel(absolutePath);
  // A linked worktree holds a `.git` FILE; the main checkout holds the directory.
  if (toplevel === undefined || statSync(join(toplevel, ".git")).isDirectory()) return undefined;
  const commonDir = resolveGitCommonDir(toplevel);
  if (basename(commonDir) !== ".git") return undefined;
  return join(dirname(commonDir), relative(toplevel, absolutePath));
}
