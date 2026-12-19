// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * GitIgnoreFloor — what git itself ignores, as one admission floor no
 * `.contextignore` `!` can lift.
 */

import { existsSync, promises as fs, readFileSync } from "node:fs";
import { join } from "node:path";

import ignore, { type Ignore } from "ignore";

const GITIGNORE_FILE_NAME = ".gitignore";

/**
 * Rewrite one `.gitignore`'s lines so a root-relative matcher applies them as
 * git does from `directory` (repo-relative POSIX, `""` = root): a pattern with
 * a leading or inner slash is anchored to `directory`, any other one matches at
 * every depth under it. Comments and blank lines drop out; `!` survives.
 */
export function scopeGitignorePatterns(content: string, directory: string): string[] {
  const scoped: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    if (line.trim().length === 0 || line.startsWith("#")) continue;
    if (directory.length === 0) {
      scoped.push(line);
      continue;
    }
    const negated = line.startsWith("!");
    const body = negated ? line.slice(1) : line;
    if (body.trim().length === 0) continue;
    const anchored = body.startsWith("/") || body.replace(/\/+\s*$/, "").includes("/");
    const rooted = anchored ? `${directory}/${body.replace(/^\/+/, "")}` : `${directory}/**/${body}`;
    scoped.push(negated ? `!${rooted}` : rooted);
  }
  return scoped;
}

/**
 * Git's ignore verdict over a scanned root: global excludes and
 * `$GIT_DIR/info/exclude` (lowest precedence), the root `.gitignore`, then every
 * nested `.gitignore`, deeper files outranking shallower ones and `!` working
 * inside this layer exactly as in git. Nested files load lazily, the first time
 * a path below their directory is asked about — the scanner's own walk asks in
 * descent order, so no second tree walk happens. A directory git ignores is
 * never opened for its `.gitignore`: nothing beneath it can be re-included.
 */
export class GitIgnoreFloor {
  private readonly matcher: Ignore = ignore();
  /** Repo-relative POSIX directory → whether git ignores it; a non-ignored entry's `.gitignore` is loaded. */
  private readonly directoryVerdicts = new Map<string, boolean>();

  private constructor(
    private readonly rootPath: string,
    /** The eagerly read pattern sources, in load order — what the admission digest hashes. */
    readonly sources: readonly string[],
  ) {
    for (const source of sources) this.matcher.add(source);
  }

  /** Read `excludeFiles` (missing or unreadable ones skipped) and the root `.gitignore`. */
  static async load(rootPath: string, excludeFiles: readonly (string | undefined)[]): Promise<GitIgnoreFloor> {
    const sources: string[] = [];
    for (const ignoreFilePath of [...excludeFiles, join(rootPath, GITIGNORE_FILE_NAME)]) {
      if (!ignoreFilePath) continue;
      try {
        sources.push(await fs.readFile(ignoreFilePath, "utf-8"));
      } catch {
        // A missing or unreadable ignore file leaves the other sources in place.
      }
    }
    return new GitIgnoreFloor(rootPath, sources);
  }

  /** Whether git ignores the repo-relative path; a trailing `/` marks a directory probe. */
  ignores(relativePath: string): boolean {
    return this.matcher.ignores(this.loadAncestors(relativePath));
  }

  /** The matcher's verdict with the deciding rule — `ignores` plus `rule`, for exclusion reports. */
  test(relativePath: string): ReturnType<Ignore["test"]> {
    return this.matcher.test(this.loadAncestors(relativePath));
  }

  /**
   * Load the `.gitignore` of every proper ancestor directory of `relativePath`,
   * shallowest first, stopping at the first one git ignores. Returns the POSIX
   * form of the path.
   */
  private loadAncestors(relativePath: string): string {
    const posixPath = relativePath.includes("\\") ? relativePath.split("\\").join("/") : relativePath;
    const end = posixPath.endsWith("/") ? posixPath.length - 1 : posixPath.length;
    for (let slash = posixPath.indexOf("/"); slash !== -1 && slash < end; slash = posixPath.indexOf("/", slash + 1)) {
      if (this.directoryIgnored(posixPath.slice(0, slash))) break;
    }
    return posixPath;
  }

  /** Call in ancestor order: the verdict needs every shallower `.gitignore` already loaded. */
  private directoryIgnored(directory: string): boolean {
    const cached = this.directoryVerdicts.get(directory);
    if (cached !== undefined) return cached;
    const verdict = this.matcher.ignores(`${directory}/`);
    if (!verdict) this.loadNested(directory);
    this.directoryVerdicts.set(directory, verdict);
    return verdict;
  }

  private loadNested(directory: string): void {
    const gitignorePath = join(this.rootPath, directory, GITIGNORE_FILE_NAME);
    // existsSync first: most directories hold no `.gitignore`, and a thrown
    // ENOENT per directory costs more than the stat.
    if (!existsSync(gitignorePath)) return;
    let content: string;
    try {
      content = readFileSync(gitignorePath, "utf-8");
    } catch {
      return;
    }
    const patterns = scopeGitignorePatterns(content, directory);
    if (patterns.length > 0) this.matcher.add(patterns);
  }
}
