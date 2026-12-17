/**
 * The answer-level part of `find_symbol(contains:)` (bd tea-rags-mcp-d0z7b.6):
 * how many lines matched, how many members enclose them, whether the match
 * stopped early, and the matched lines no indexed chunk encloses.
 */

/** Members a `contains:` page answers when the request names no `limit`. */
export const CONTAINS_DEFAULT_LIMIT = 10;

/** Most members one `contains:` page answers — bodies past ~20 outrun the full-text budget anyway. */
export const CONTAINS_MAX_LIMIT = 20;

/**
 * Most uncovered lines one answer quotes in `lineTexts`, across all files — the
 * lines past it stay in `lines` for a read; a lockfile hit must not flood the answer.
 */
export const CONTAINS_UNCOVERED_TEXT_MAX_LINES = 40;

/** Matched lines of one file no indexed chunk encloses (config, DSL, unindexed files). */
export interface UncoveredHits {
  relativePath: string;
  /** 1-based, ascending, distinct. */
  lines: number[];
  /**
   * Text of `lines[i]` at index i — a prefix of `lines`, shorter once the answer's
   * {@link CONTAINS_UNCOVERED_TEXT_MAX_LINES} quota is spent. Absent when no line text was read.
   */
  lineTexts?: string[];
  /** Federated search only: the project whose target read these lines (bd tea-rags-mcp-xjw2c). */
  project?: string;
  /** Federated search only: that target's collection (`main` or a sub-collection name). */
  collection?: string;
}

export interface ContainsMatchSummary {
  /** Matched lines the answer accounts for: in members or `uncovered`. */
  totalHits: number;
  /** Members enclosing a hit, before `limit` / `offset` paging. */
  totalMembers: number;
  /** The matcher stopped at its hit cap: more lines match than were read. */
  truncated: boolean;
  uncovered: UncoveredHits[];
}
