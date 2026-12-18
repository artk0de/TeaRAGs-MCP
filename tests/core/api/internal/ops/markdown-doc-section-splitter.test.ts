/**
 * `MarkdownDocSectionSplitter` (bd tea-rags-mcp-kv08a) — the api-layer
 * implementation of the `DocSectionSplitter` port over the production
 * markdown chunker, shared by the review `docReferences` section (T4) and the
 * doc-reference completion hook (T3): heading sections with their heading
 * chain and lines, fenced code blocks dropped, the prepended breadcrumb
 * stripped.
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

const BILLING_DOC = [
  "# Guide",
  "",
  "Intro text that is long enough to stand as its own section of the guide document.",
  "",
  "## Billing",
  "",
  "Calls `Billing::Charge#perform` before settling the invoice for the account.",
  "",
  "```ts",
  "const charge = new Charge();",
  "charge.perform();",
  "```",
  "",
  "## Refunds",
  "",
  "Refunds go through `Billing::Refund#issue` once the charge is settled.",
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

  it("splits a document into heading sections, without code blocks or breadcrumbs", async () => {
    const sections = await new MarkdownDocSectionSplitter({ maxChunkSize: 120 }).split("docs/guide.md", BILLING_DOC);

    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections) {
      expect(section.relPath).toBe("docs/guide.md");
      expect(section.startLine).toBeGreaterThanOrEqual(1);
      expect(section.endLine).toBeGreaterThanOrEqual(section.startLine);
      expect(section.text).not.toContain("const charge = new Charge();");
      expect(section.text).not.toMatch(/^Guide > /u);
    }
    const refunds = sections.find((s) => s.text.includes("Billing::Refund#issue"));
    expect(refunds?.headingPath).toEqual(["Guide", "Refunds"]);
    expect(sections.some((s) => s.text.includes("Billing::Charge#perform"))).toBe(true);
  });

  it("yields no section for an empty document", async () => {
    expect(await new MarkdownDocSectionSplitter({ maxChunkSize: 2500 }).split("docs/empty.md", "")).toEqual([]);
  });
});
