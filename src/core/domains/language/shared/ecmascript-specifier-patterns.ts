/**
 * `prefix*suffix` pattern tables keyed by module specifier — the shape tsconfig
 * / jsconfig `paths` and package.json `exports` / `imports` share.
 */

/** The winning entry of a pattern table, and what its `*` stood for. */
export interface SpecifierPatternMatch<T> {
  pattern: string;
  value: T;
  /** Text the pattern's `*` stood for; empty for an exact (starless) pattern. */
  captured: string;
}

/**
 * The entry `specifier` resolves against, or `null`.
 *
 * An exact pattern wins outright: at most one literal can equal the specifier.
 * Among the others the LONGEST matching prefix wins, as in `tsc` and Node, so
 * `api/mocks/*` beats both `api/*` and `*` on `api/mocks/getClient` whatever
 * order the table declares them in. The bare `"*"` is a pattern like any other
 * (bd tea-rags-mcp-t6ycg).
 */
export function selectSpecifierPattern<T>(
  specifier: string,
  table: Readonly<Record<string, T>>,
): SpecifierPatternMatch<T> | null {
  let best: SpecifierPatternMatch<T> | null = null;
  let bestPrefixLength = -1;

  for (const [pattern, value] of Object.entries(table)) {
    const star = pattern.indexOf("*");
    if (star < 0) {
      if (pattern === specifier) return { pattern, value, captured: "" };
      continue;
    }

    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
    if (specifier.length < prefix.length + suffix.length) continue;

    if (prefix.length <= bestPrefixLength) continue;
    bestPrefixLength = prefix.length;
    best = { pattern, value, captured: specifier.slice(prefix.length, specifier.length - suffix.length) };
  }

  return best;
}
