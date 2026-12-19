/**
 * The doc archive (bd tea-rags-mcp-ltqx3, spec decision 1): dated records of
 * past intent — plans, specs and the plugin's benchmark records — not guidance. The doc drift audit leaves
 * them out by default, `review_changes` counts them instead of listing them,
 * and the prime line counts live docs only. A constant, not configuration,
 * until a second project needs a different set.
 */
import { compilePathPatternMatcher, type PathPatternMatcher } from "../../../../primitives/paths/index.js";

/** Doc path globs of the archive. */
export const DOC_ARCHIVE_GLOBS: readonly string[] = [
  "docs/superpowers/plans/**",
  "docs/superpowers/specs/**",
  ".claude-plugin/.benchmarks/**",
];

const archiveMatchers: readonly PathPatternMatcher[] = DOC_ARCHIVE_GLOBS.map((glob) =>
  compilePathPatternMatcher(glob),
).filter((matcher): matcher is PathPatternMatcher => matcher !== undefined);

/** Whether `docRelPath` lies in the archive. */
export function isArchiveDoc(docRelPath: string): boolean {
  return archiveMatchers.some((isMatch) => isMatch(docRelPath));
}
