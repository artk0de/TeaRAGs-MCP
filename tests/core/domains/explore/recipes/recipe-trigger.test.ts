/**
 * One trigger against one line (bd tea-rags-mcp-hyp8y.6): a string is a code
 * literal, `{ regex }` a pattern.
 */
import { describe, expect, it } from "vitest";

import { describeRecipeTrigger, recipeTriggerMatcher } from "../../../../../src/core/domains/explore/index.js";

describe("recipeTriggerMatcher", () => {
  it("takes a string literally, at any column", () => {
    const matches = recipeTriggerMatcher("a.b(");
    expect(matches(`${" ".repeat(5000)}a.b(c)`)).toBe(true);
    expect(matches("axb(c)")).toBe(false);
  });

  it("takes a pattern as a regular expression", () => {
    const matches = recipeTriggerMatcher({ regex: "a.b\\(" });
    expect(matches("  axb(c)")).toBe(true);
    expect(matches("ab(c)")).toBe(false);
  });

  it("tests a pattern on the first 200 characters of a line", () => {
    const matches = recipeTriggerMatcher({ regex: "foo" });
    expect(matches(`${" ".repeat(197)}foo`)).toBe(true);
    expect(matches(`${" ".repeat(198)}foo`)).toBe(false);
  });
});

describe("describeRecipeTrigger", () => {
  it("shows a literal as it is and a pattern as the recipe file writes it", () => {
    expect(describeRecipeTrigger("fetch(")).toBe("fetch(");
    expect(describeRecipeTrigger({ regex: "fetch\\w*\\(" })).toBe("regex: fetch\\w*\\(");
  });
});
