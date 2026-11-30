/**
 * The answer-level part of `find_symbol(contains:)` (bd tea-rags-mcp-d0z7b.6):
 * how many lines matched, how many members enclose them, whether the match
 * stopped early, and the matched lines no indexed chunk encloses.
 */

/** Members a `contains:` page answers when the request names no `limit`. */
export const CONTAINS_DEFAULT_LIMIT = 10;

/** Most members one `contains:` page answers — bodies past ~20 outrun the full-text budget anyway. */
export const CONTAINS_MAX_LIMIT = 20;

/** Matched lines of one file no indexed chunk encloses (config, DSL, unindexed files). */
export interface UncoveredHits {
  relativePath: string;
  /** 1-based, ascending, distinct. */
  lines: number[];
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
