/**
 * Git history the doc-reference hook reads to stamp a section's first stamp
 * (bd tea-rags-mcp-ltqx3, spec decision 5). Implemented over the git CLI in
 * `adapters/vcs/git/git-cli/doc-history.ts` and injected by bootstrap, so the
 * codegraph trajectory never imports a VCS adapter.
 */

/**
 * The newest commit behind a path or a line. `sha: null` = not committed yet
 * (a working-tree change or an untracked file); its `time` is then
 * `Number.POSITIVE_INFINITY`, newer than every commit.
 */
export interface DocCommit {
  sha: string | null;
  /** Author time of the commit, unix seconds. */
  time: number;
}

/** One project's history, paths relative to the project root. */
export interface DocHistory {
  /**
   * The newest commit of every path the history knows, in one pass; paths with
   * uncommitted changes map to an uncommitted {@link DocCommit}.
   */
  lastCommitByPath: () => Promise<ReadonlyMap<string, DocCommit>>;
  /**
   * The newest commit that added or deleted a file directly in each directory
   * (bd tea-rags-mcp-bwilt.1), from the same pass as {@link lastCommitByPath}.
   * A modified file does not change membership. Directories with an
   * uncommitted add, delete or untracked file map to an uncommitted
   * {@link DocCommit}. Root-level files have no directory key: keys are never
   * empty.
   */
  lastMembershipChangeByDirectory: () => Promise<ReadonlyMap<string, DocCommit>>;
  /** The newest commit of each working-tree line (index 0 = line 1); `undefined` when the file cannot be blamed. */
  blameLines: (relPath: string) => Promise<readonly DocCommit[] | undefined>;
}

/** The project's history; `undefined` when it has none to answer from (no repo, no git, shallow clone). */
export type DocHistoryOpener = (projectRoot: string) => Promise<DocHistory | undefined>;
