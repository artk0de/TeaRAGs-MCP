/**
 * What a trigger pattern may be (bd tea-rags-mcp-hyp8y.6): JavaScript regular
 * expressions backtrack, so a pattern is accepted only when its cost on one
 * line is bounded.
 */
import { describe, expect, it } from "vitest";

import { recipeTriggerMatcher } from "../../../../../../../src/core/domains/explore/index.js";
import { findTriggerPatternDefect } from "../../../../../../../src/core/domains/ingest/pipeline/chunker/recipe/trigger-pattern.js";

/** CPU time of this thread, not wall time: neither a busy machine nor other threads of the process stretch it. */
const WORST_LINE_CPU_MS = 1500;

describe("findTriggerPatternDefect", () => {
  it.each([
    "process\\.kill\\([^,]+, 0\\)",
    "--project \\$\\{\\w*[cC]ollectionName",
    "\\.map\\(\\((\\w+)\\) => \\w+\\.author\\)",
    "\\bnew (?:Map|Set)\\(",
    "elapsed(?:Ms)?\\)\\.toBeLessThan\\(",
    "a{3}bcd",
    "^import .+? from",
    "[\\]a-z]{0,3}foo{ x",
    "(foo|bar)baz",
  ])("accepts %s", (source) => {
    expect(findTriggerPatternDefect(source)).toBeUndefined();
  });

  it.each([
    ["a syntax error", "foo(", /not a valid regular expression/],
    ["more than 200 characters", "a".repeat(201), /201 characters, at most 200/],

    ["a pattern that matches the empty string", "(?:abc)?", /3 literal characters/],
    ["a wildcard", ".+", /3 literal characters/],
    ["classes only", "\\w+[(][a-z]+", /3 literal characters/],
    ["one short alternative beside long ones", "process|x", /3 literal characters/],
    ["indentation", "    ", /3 literal characters/],

    ["a lookahead", "abc(?=d)", /lookaround/],
    ["a negative lookahead", "abc(?!d)", /lookaround/],
    ["a lookbehind", "(?<=a)bcd", /lookaround/],
    ["a negative lookbehind", "(?<!a)bcd", /lookaround/],
    ["a named group", "(?<name>abc)", /\(\?:/],
    ["a backreference", "(abc)\\1", /backreference/],
    ["a named backreference", "abc\\k<n>", /backreference/],
    ["an escape outside the supported set", "abc\\p", /\\p/],
    ["an unescaped dollar", "--project ${collectionName", /\\\$/],

    ["(a+)+$", "(a+)+$", /quantified group/],
    ["(a|a)*$", "(a|a)*$", /quantified group/],
    ["(.*)*x", "(.*)*x", /quantified group/],
    ["(a?){30}", "abc(a?){30}", /quantified group/],
    ["a repeat hidden one group deeper", "abc(?:(?:a+)b)*", /quantified group/],
    ["(\\w+\\.)+foo", "(\\w+\\.)+foo", /quantified group/],

    ["three unbounded repeats", "foo.*bar.*baz.*qux", /3 unbounded/],
    ["an open-ended brace as a third one", "foo.*bar.*baz.{2,}qux", /3 unbounded/],
    ["a row of optional parts", `${"a?".repeat(3)}bcd`, /ways/],
    ["a row of alternatives", "(a|a)(a|a)(a|a)bcd", /ways/],
    ["a wide bounded repeat", "foo.{0,4}bar", /5 ways/],
    ["a long exact repeat", "foo.{5}bar", /5 ways/],
    ["a long minimum", "foo.{5,}bar", /5 ways/],
  ])("rejects %s", (_label, source, reason) => {
    expect(findTriggerPatternDefect(source)).toMatch(reason);
  });

  it("keeps the worst accepted patterns cheap on a line built against them", () => {
    const worst = [
      "a*a*a{0,3}aab",
      "a*a*a{4}aab",
      "a+a+(a|a|a|a)aaab",
      ".*.*(?:.|.)(?:.|.)foo",
      `.*.*.?.?${"(.)".repeat(40)}baa`,
      `a*a*a?a?${"[ab]".repeat(40)}caa`,
    ];
    const line = "a".repeat(1_000_000);
    for (const regex of worst) {
      expect(findTriggerPatternDefect(regex)).toBeUndefined();
      const matches = recipeTriggerMatcher({ regex });
      // The cheapest of three: a pause of the shared worker thread is charged to
      // whichever attempt it hits, while a costly pattern is costly every time.
      const attemptsCpuMs = [1, 2, 3].map(() => {
        const cpuBefore = process.threadCpuUsage();
        expect(matches(line)).toBe(false);
        return process.threadCpuUsage(cpuBefore).user / 1000;
      });
      expect(Math.min(...attemptsCpuMs)).toBeLessThan(WORST_LINE_CPU_MS);
    }
  });
});
