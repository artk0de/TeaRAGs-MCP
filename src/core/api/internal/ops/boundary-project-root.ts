import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { BOUNDARY_DRAFT_FILE, PROJECT_CONFIG_DIR_NAME } from "../../../adapters/filesystem/project-config-dir.js";

/**
 * The project `tea-rags boundaries` acts on when asked about `path`: the nearest
 * directory at or above it that declares `.tea-rags/boundaries.yml`, never above
 * its git top level; without a declaration, that top level; outside git, the
 * directory itself. A nested repository and a linked worktree have a `.git` of
 * their own, so each is its own project. `undefined` when `path` does not exist.
 *
 * With `draft`, a draft marks a project as a declaration does: a package holding
 * only a draft is judged where saving it as `boundaries.yml` would put its root.
 */
export function resolveBoundaryProjectRoot(path: string, { draft }: { draft?: boolean } = {}): string | undefined {
  const stats = statSync(path, { throwIfNoEntry: false });
  if (stats === undefined) return undefined;
  const start = realpathSync(stats.isDirectory() ? path : dirname(path));
  let directory = start;
  for (;;) {
    if (existsSync(join(directory, PROJECT_CONFIG_DIR_NAME, "boundaries.yml"))) return directory;
    if (draft && existsSync(join(directory, BOUNDARY_DRAFT_FILE))) return directory;
    if (existsSync(join(directory, ".git"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return start;
    directory = parent;
  }
}

/** Whether git can tell what changed under `root`: some directory at or above it has a `.git`. */
export function isInGitRepository(root: string): boolean {
  for (let directory = root; ; directory = dirname(directory)) {
    if (existsSync(join(directory, ".git"))) return true;
    if (dirname(directory) === directory) return false;
  }
}
