import { describe, expect, it } from "vitest";

import {
  formatCappedLines,
  formatCollectionCatalogLine,
  formatCollectionIndexOutcomeLine,
  truncateCollectionDescription,
} from "../../../../src/core/api/public/project-format.js";

const more = (k: number) => `+${k} more`;

describe("formatCappedLines", () => {
  it("returns all lines without a tail when they fit", () => {
    expect(formatCappedLines(["aa", "bb"], { maxChars: 100, more })).toBe("aa\nbb");
  });

  it("stops before exceeding maxChars including the tail line", () => {
    const out = formatCappedLines(["aaaa", "bbbb", "cccc"], { maxChars: 12, more });
    expect(out).toBe("aaaa\n+2 more");
    expect(out.length).toBeLessThanOrEqual(12);
  });

  it("honours maxLines", () => {
    expect(formatCappedLines(["a", "b", "c"], { maxLines: 2, maxChars: 100, more })).toBe("a\nb\n+1 more");
  });

  it("emits only the tail when maxChars is smaller than the first line", () => {
    expect(formatCappedLines(["aaaaaaaaaa", "b"], { maxChars: 8, more })).toBe("+2 more");
  });

  it("returns empty string for no lines", () => {
    expect(formatCappedLines([], { maxChars: 10, more })).toBe("");
  });
});

describe("truncateCollectionDescription", () => {
  it("keeps exactly 100 chars", () => {
    const s = "x".repeat(100);
    expect(truncateCollectionDescription(s)).toBe(s);
  });

  it("cuts 101 chars to 100 including the ellipsis", () => {
    const out = truncateCollectionDescription("x".repeat(101));
    expect(out).toHaveLength(100);
    expect(out.endsWith("…")).toBe(true);
  });

  it("truncates multibyte text by string length", () => {
    const out = truncateCollectionDescription("я".repeat(150), 10);
    expect(out).toBe(`${"я".repeat(9)}…`);
  });
});

describe("formatCollectionCatalogLine", () => {
  it("renders name, type, description, files and model", () => {
    expect(
      formatCollectionCatalogLine({ name: "tests", type: "tests", description: "unit tests", model: "m1", files: 12 }),
    ).toBe("tests [tests] — unit tests · 12 files · m1");
  });

  it("omits files when unknown", () => {
    expect(formatCollectionCatalogLine({ name: "docs", type: "docs", description: "d", model: "m1" })).toBe(
      "docs [docs] — d · m1",
    );
  });

  it("truncates the description to maxDescription", () => {
    const line = formatCollectionCatalogLine(
      { name: "a", type: "code", description: "x".repeat(30), model: "m", files: 1 },
      10,
    );
    expect(line).toBe(`a [code] — ${"x".repeat(9)}… · 1 files · m`);
  });
});

describe("formatCollectionIndexOutcomeLine — skipped collection (bd tea-rags-mcp-y7swm)", () => {
  it("names why a skipped collection did not run", () => {
    const line = formatCollectionIndexOutcomeLine({
      collection: "docs",
      collectionName: "code_x__docs",
      status: "skipped",
      filesRouted: 0,
      skipReason: "no enrichment provider matches codegraph. Available: git",
    });
    expect(line).toBe("docs: skipped · 0 files · 0 chunks — no enrichment provider matches codegraph. Available: git");
  });
});
