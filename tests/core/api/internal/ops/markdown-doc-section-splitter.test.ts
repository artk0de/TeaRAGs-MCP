/**
 * `MarkdownDocSectionSplitter` (bd tea-rags-mcp-kv08a T4): heading sections of
 * one markdown file over the production chunker — code blocks dropped,
 * breadcrumb stripped, heading path as plain texts.
 */
import { describe, expect, it } from "vitest";

import { MarkdownDocSectionSplitter } from "../../../../../src/core/api/internal/ops/markdown-doc-section-splitter.js";

const DOC = [
  "# Guide",
  "",
  "Intro paragraph that is long enough to be kept as its own section by the chunker.",
  "",
  "## Usage",
  "",
  "Call `Foo#bar` before you call `Foo#baz`, and read [the source](../src/foo.ts) for the details.",
  "",
  "```ts",
  "const notASection = Foo.bar();",
  "```",
  "",
].join("\n");

describe("MarkdownDocSectionSplitter", () => {
  it("answers prose sections with plain heading paths and no breadcrumb", async () => {
    const sections = await new MarkdownDocSectionSplitter({ maxChunkSize: 2500 }).split("docs/guide.md", DOC);
    const usage = sections.find((section) => section.headingPath.at(-1) === "Usage");
    expect(usage).toBeDefined();
    expect(usage?.relPath).toBe("docs/guide.md");
    expect(usage?.headingPath).toEqual(["Guide", "Usage"]);
    expect(usage?.text).toContain("`Foo#bar`");
    expect(usage?.text.startsWith("# Guide > ")).toBe(false);
    expect(sections.some((section) => section.text.includes("const notASection"))).toBe(false);
  });
});
