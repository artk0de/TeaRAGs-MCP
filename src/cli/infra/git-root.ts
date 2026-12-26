import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/** The nearest directory at or above `directory` that holds `.git` (a directory, or a worktree's file). */
export function findEnclosingGitRoot(directory: string): string | undefined {
  if (existsSync(join(directory, ".git"))) return directory;
  const parent = dirname(directory);
  return parent === directory ? undefined : findEnclosingGitRoot(parent);
}
