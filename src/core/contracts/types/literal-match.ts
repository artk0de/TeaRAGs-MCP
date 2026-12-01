/**
 * Literal matching for `find_symbol(contains:)` (bd tea-rags-mcp-d0z7b.6).
 *
 * GruntWorx A/B transcripts after read-economy round 2 still show 8–15
 * grep -> read chains per 39-question thread, and 75–93% of the searches that
 * start a chain are an alternation of several identifiers (`grep -E 'a|b|c'`).
 * So `contains:` takes up to {@link CONTAINS_MAX_LITERALS} fixed strings, OR'd,
 * and answers the members enclosing their hits in one call.
 *
 * The port answers file lines of the addressed working tree — tracked files by
 * their on-disk (dirty) content, plus the untracked files the caller names in
 * {@link LiteralMatchRequest.untrackedPaths}; ignored files never match. The
 * matcher never walks the tree for untracked files: on a 51k-file tree that walk
 * cost more than the grep itself, and the caller already holds the list in the
 * working-tree view it builds per request. Mapping a hit line to its enclosing
 * chunk is the explore domain's job, not the matcher's.
 */

/** Most literals one `contains:` request may OR together. */
export const CONTAINS_MAX_LITERALS = 5;

/** Shortest literal accepted — shorter ones match half the tree. */
export const CONTAINS_MIN_LITERAL_LENGTH = 3;

/** Hit lines read before the match stops and reports `truncated`. */
export const CONTAINS_MAX_HITS = 2_000;

/**
 * Longest line text a hit carries; a longer line is cut here and ends with `…`.
 * Minified and generated lines run to megabytes, the agent needs the key and its value.
 */
export const CONTAINS_LINE_TEXT_MAX_CHARS = 200;

/** One matched line: a line of a tree file containing at least one literal. */
export interface LiteralHit {
  /** Path relative to {@link LiteralMatchRequest.root}, forward slashes. */
  relativePath: string;
  /** 1-based line number. */
  line: number;
  /**
   * The line's text, trailing whitespace trimmed, cut at {@link CONTAINS_LINE_TEXT_MAX_CHARS}.
   * Present only when the request set {@link LiteralMatchRequest.withLineText}.
   */
  text?: string;
}

export interface LiteralMatchRequest {
  /** Absolute root of the addressed working tree. */
  root: string;
  /** 1..{@link CONTAINS_MAX_LITERALS} fixed strings (never regex), OR'd. */
  literals: readonly string[];
  ignoreCase: boolean;
  /** The find_symbol `pathPattern` (picomatch glob, relative to root); absent = whole tree. */
  pathPattern?: string;
  /** Stop after this many hit lines and set `truncated`. */
  maxHits: number;
  /**
   * Untracked tree files (relative to root) the caller already knows; matched in
   * addition to tracked files. Absent or empty → tracked files only; the matcher
   * never walks the tree for untracked files.
   */
  untrackedPaths?: readonly string[];
  /** Answer each hit's line {@link LiteralHit.text}; absent → line numbers only. */
  withLineText?: boolean;
}

export interface LiteralMatchOutcome {
  /** Ordered by relativePath, then line; one entry per matched line. */
  hits: LiteralHit[];
  /** True when the match stopped at `maxHits`. */
  truncated: boolean;
}

/** Port: finds the tree lines containing any of the requested literals. */
export interface LiteralMatcher {
  match: (request: LiteralMatchRequest) => Promise<LiteralMatchOutcome>;
}
