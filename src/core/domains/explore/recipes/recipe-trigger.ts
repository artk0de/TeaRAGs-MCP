/**
 * One recipe trigger against one line of code (bd tea-rags-mcp-hyp8y.6): a
 * plain string is a code literal, `{ regex }` a pattern.
 */

import type { RecipeTrigger } from "../../../contracts/types/recipe.js";

/** The cost of a pattern grows with the cube of this; the recipe parser bounds the rest. */
const PATTERN_LINE_PREFIX_CHARS = 200;

/** The test of a trigger on a line; a pattern sees the first `PATTERN_LINE_PREFIX_CHARS` characters only. */
export function recipeTriggerMatcher(trigger: RecipeTrigger): (line: string) => boolean {
  if (typeof trigger === "string") return (line) => line.includes(trigger);
  const pattern = new RegExp(trigger.regex);
  return (line) => pattern.test(line.slice(0, PATTERN_LINE_PREFIX_CHARS));
}

/** A literal as it is, a pattern as its recipe file writes it: `regex: <source>`. */
export function describeRecipeTrigger(trigger: RecipeTrigger): string {
  return typeof trigger === "string" ? trigger : `regex: ${trigger.regex}`;
}
