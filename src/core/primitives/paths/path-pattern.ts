/**
 * The exact meaning of a `pathPattern` — the one predicate every tool that takes
 * one answers by.
 *
 * Two layers enforce it: the explore strategies, narrowing the superset the
 * Qdrant text pre-filter returns (bd tea-rags-mcp-xf01b), and the DuckDB graph
 * adapter, scoping `find_cycles`. An adapter may not import a domain, so the
 * foundation is the only home both can reach; sharing one matcher is what keeps
 * the tools from disagreeing on what a pattern selects.
 *
 * Semantics — picomatch, as the MCP schema promises, with two choices on top:
 * - `dot: true`. Indexed files live under dot directories (`.claude/`,
 *   `.github/`); a glob that silently skipped them would hide real results.
 * - A leading `!` negates the WHOLE pattern and a leading `/` is dropped, which
 *   is how `globToTextFilter` (`adapters/qdrant/filters/glob.ts`) lowers the same
 *   pattern into its pre-filter.
 */

import picomatch from "picomatch";

const GLOB_OPTIONS = { dot: true } as const;

/** True iff a project-relative path is selected by the compiled `pathPattern`. */
export type PathPatternMatcher = (relativePath: string) => boolean;

/**
 * Compile a `pathPattern` into its matcher. No pattern — absent, empty, or a bare
 * `!` — constrains nothing, and returns `undefined` so callers can skip the
 * filter entirely.
 */
export function compilePathPatternMatcher(pathPattern: string | undefined): PathPatternMatcher | undefined {
  if (!pathPattern) return undefined;
  const negated = pathPattern.startsWith("!");
  const body = (negated ? pathPattern.slice(1) : pathPattern).replace(/^\/+/, "");
  if (body.trim().length === 0) return undefined;
  const isMatch = compileGlobMatcher(body);
  return negated ? (relativePath) => !isMatch(relativePath) : (relativePath) => isMatch(relativePath);
}

/**
 * The one picomatch configuration of a single glob body (no `!` / leading `/`
 * handling): `dot: true`, single-alternative braces unwrapped. Shared with the
 * collection route matcher so scopes and `pathPattern` never disagree on a glob.
 */
export function compileGlobMatcher(glob: string): PathPatternMatcher {
  return picomatch(unwrapSingleAlternativeBraces(glob), GLOB_OPTIONS);
}

/**
 * {@link compileGlobMatcher} as a RegExp, for consumers that must run without
 * picomatch. The matcher also accepts a path spelled exactly like the glob
 * (`app/(auth)/page.tsx`, where the grammar reads `(auth)` as a group);
 * `picomatch.makeRe` does not, so that text is a second alternative here.
 */
export function compileGlobRegExp(glob: string): RegExp {
  const literal = unwrapSingleAlternativeBraces(glob).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const grammar = compileGlobGrammarRegExp(glob);
  return new RegExp(`(?:^${literal}$|${grammar.source})`, grammar.flags);
}

/**
 * {@link compileGlobRegExp} without the literal-text alternative, for a caller
 * that rewrites a part of the source and needs that part to occur once.
 */
export function compileGlobGrammarRegExp(glob: string): RegExp {
  return picomatch.makeRe(unwrapSingleAlternativeBraces(glob), GLOB_OPTIONS);
}

/** Glob metacharacters that end a pathPattern's literal prefix. */
const GLOB_META = /[*?{[]/;

/**
 * The literal `rel_path` prefix of a `pathPattern`: everything before its first
 * glob metacharacter (`* ? { [`), with a leading `./` or `/` dropped — a
 * repo-relative path carries neither, as {@link compilePathPatternMatcher} also
 * decides. `""` for no pattern or one opening with a wildcard: no narrowing.
 *
 * The scope of the reads that filter by prefix instead of matching the glob —
 * the ontology report and the naming lexicon narrow `cg_identifiers` by
 * `rel_path LIKE prefix%` (bd tea-rags-mcp-1hj3o). A superset of what the
 * pattern selects; a negated pattern is not a prefix and is not special-cased.
 */
export function pathPatternLiteralPrefix(pathPattern: string | undefined): string {
  if (!pathPattern) return "";
  const meta = pathPattern.search(GLOB_META);
  return (meta === -1 ? pathPattern : pathPattern.slice(0, meta)).replace(/^\.?\//, "");
}

/** A brace group holding one alternative: no nested brace, no comma, not a `a..b` range. */
const SINGLE_ALTERNATIVE_BRACE = /(^|[^\\])\{((?:(?!\.\.)[^{},])*)\}/;

/**
 * Replace every `{x}` with `x`, innermost first. picomatch reads a one-alternative
 * group as literal text, while `globToTextFilter` expands it to its alternative —
 * and a brace list built over a set of paths collapses to `{path}` when the set
 * has one member. Unwrapping keeps the exact filter inside the pre-filter's
 * superset instead of answering such a pattern with nothing.
 */
function unwrapSingleAlternativeBraces(pattern: string): string {
  let current = pattern;
  for (let next = current.replace(SINGLE_ALTERNATIVE_BRACE, "$1$2"); next !== current; ) {
    current = next;
    next = current.replace(SINGLE_ALTERNATIVE_BRACE, "$1$2");
  }
  return current;
}
