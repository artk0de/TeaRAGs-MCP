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

describe("MarkdownDocSectionSplitter — extraction precision (bd tea-rags-mcp-ac9l0)", () => {
  const splitter = new MarkdownDocSectionSplitter({ maxChunkSize: 2500 });

  it("F4 drops a ```markdown / ```md fenced block, whose chunk carries the markdown language", async () => {
    const doc = [
      "# Guide",
      "",
      "Intro paragraph that is long enough to be kept as its own section by the chunker.",
      "",
      "```markdown",
      "## Example heading inside a fence",
      "Call `Fenced::Example#run` and read [x](src/fenced.ts) — this is sample text only.",
      "```",
      "",
      "```md",
      "Another fenced sample naming `Fenced::Other#go` with enough length to be chunked.",
      "```",
      "",
    ].join("\n");
    const sections = await splitter.split("docs/guide.md", doc);
    expect(sections.length).toBeGreaterThan(0);
    expect(sections.some((s) => s.text.includes("Fenced::Example#run"))).toBe(false);
    expect(sections.some((s) => s.text.includes("Fenced::Other#go"))).toBe(false);
  });

  it("F4 near miss: a ```ts fence is still ignored and the prose section is kept", async () => {
    const sections = await splitter.split("docs/guide.md", DOC);
    expect(sections.some((s) => s.text.includes("const notASection"))).toBe(false);
    expect(sections.some((s) => s.text.includes("`Foo#bar`"))).toBe(true);
  });

  it("F8 answers one whole-document section for a doc under the chunker's size floor", async () => {
    const doc = "# Tiny\n\nSee `Foo#bar`.\n";
    expect(await splitter.split("docs/tiny.md", doc)).toEqual([
      { relPath: "docs/tiny.md", headingPath: ["Tiny"], startLine: 1, endLine: 3, text: "# Tiny\n\nSee `Foo#bar`." },
    ]);
    expect(await splitter.split("docs/tiny2.md", "See `Foo#bar`.")).toEqual([
      { relPath: "docs/tiny2.md", headingPath: [], startLine: 1, endLine: 1, text: "See `Foo#bar`." },
    ]);
  });

  it("F8 near miss: a blank tiny doc still yields nothing, a normal doc is unchanged", async () => {
    expect(await splitter.split("docs/blank.md", "\n   \n")).toEqual([]);
    const sections = await splitter.split("docs/guide.md", DOC);
    expect(sections.find((s) => s.headingPath.at(-1) === "Usage")?.headingPath).toEqual(["Guide", "Usage"]);
  });

  it("B5 keeps only ancestry in a merged small doc's heading path, never sibling headings", async () => {
    const doc = [
      "# Billing guide",
      "",
      "Short intro for billing.",
      "",
      "## Refunds",
      "",
      "Refund via `Billing::Refund#issue`.",
      "",
      "## Invoices",
      "",
      "Invoice via `Billing::Invoice#send`.",
    ].join("\n");
    const sections = await splitter.split("docs/billing.md", doc);
    expect(sections).toHaveLength(1);
    expect(sections[0]?.headingPath).toEqual(["Billing guide"]);
  });

  it("B5 near miss: a section with a nested child keeps the full ancestry chain", async () => {
    const doc = [
      "# Guide",
      "",
      "Intro paragraph that is long enough to be kept as its own section by the chunker.",
      "",
      "## Usage",
      "",
      "Usage text that is long enough to open its own chunk in the guide, really it is.",
      "",
      "### Details",
      "",
      "Details text.",
    ].join("\n");
    const sections = await splitter.split("docs/guide.md", doc);
    const usage = sections.find((s) => s.text.includes("Usage text"));
    expect(usage?.headingPath).toEqual(["Guide", "Usage", "Details"]);
  });
});

describe("MarkdownDocSectionSplitter — inline code in headings (bd tea-rags-mcp-7m6lf)", () => {
  it("agrees with the chunker: sibling `Recipe x` sections get distinct heading paths", async () => {
    const recipes = ["tests-at-risk", "fixture-lookup", "test-flakiness"];
    const body = (name: string): string =>
      `The ${name} recipe body explains when to run it, what to read first and what to return. `.repeat(6);
    const doc = [
      "# Skill",
      "",
      "Intro paragraph that is long enough to stand as its own section of this skill document.",
      "",
      "## Recipe routing",
      "",
      ...recipes.flatMap((name) => [`### Recipe \`${name}\``, "", body(name), ""]),
    ].join("\n");
    const sections = await new MarkdownDocSectionSplitter({ maxChunkSize: 700 }).split("SKILL.md", doc);
    const leaves = sections.map((s) => s.headingPath.at(-1));
    for (const name of recipes) expect(leaves).toContain(`Recipe ${name}`);
    expect(leaves).not.toContain("Recipe ");
  });
});

describe("MarkdownDocSectionSplitter — fenced code of a section (bd tea-rags-mcp-rgogz)", () => {
  const FENCE = "```";
  const guide = (filler: string): string =>
    [
      "# Guide",
      "",
      filler,
      "",
      "## Shell",
      "",
      filler,
      "",
      `${FENCE}bash`,
      "export POOL_SIZE=1",
      FENCE,
      "",
      "## Client",
      "",
      filler,
      "",
      `${FENCE}json`,
      '{ "env": { "POOL_TTL": "1" } }',
      FENCE,
    ].join("\n");

  it("hands each section its own fences beside a text that stays prose", async () => {
    const filler = "Prose long enough for the section to stand on its own in the index of this guide. ".repeat(6);
    const sections = await new MarkdownDocSectionSplitter({ maxChunkSize: 700 }).split("docs/guide.md", guide(filler));
    const fencedOf = (heading: string): string | undefined =>
      sections.find((s) => s.headingPath.at(-1) === heading)?.fencedText;
    expect(fencedOf("Shell")).toContain("export POOL_SIZE=1");
    expect(fencedOf("Shell")).not.toContain("POOL_TTL");
    expect(fencedOf("Client")).toContain("POOL_TTL");
    expect(sections.every((s) => !s.text.includes("POOL_"))).toBe(true);
    expect(sections[0]).not.toHaveProperty("fencedText");
  });

  it("keeps the fences of a document under the size floor", async () => {
    const [section] = await new MarkdownDocSectionSplitter({ maxChunkSize: 700 }).split("docs/a.md", guide("x"));
    expect(section.fencedText).toContain("export POOL_SIZE=1");
    expect(section.fencedText).toContain("POOL_TTL");
    expect(section.text).not.toContain("POOL_");
  });
});
