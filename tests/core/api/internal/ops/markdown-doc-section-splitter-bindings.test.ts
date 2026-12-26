/**
 * Frontmatter code bindings (bd tea-rags-mcp-ltqx3.7): `covers` binds a page,
 * `sections` binds the text under one heading. Each binding is one extra
 * section; the text it covers is no longer tracked by its own mentions.
 */
import { describe, expect, it } from "vitest";

import { MarkdownDocSectionSplitter } from "../../../../../src/core/api/internal/ops/markdown-doc-section-splitter.js";
import type { DocSection } from "../../../../../src/core/contracts/types/doc-section-splitter.js";

const PROSE = "Reader-facing prose that is long enough to be kept as a section of its own by the chunker.";

const BODY = [
  "# Page",
  "",
  PROSE,
  "",
  "## Hotspots",
  "",
  `${PROSE} Mentions \`Foo#hot\`.`,
  "",
  "```bash",
  "## not a heading",
  "```",
  "",
  "### Detail",
  "",
  `${PROSE} Deeper.`,
  "",
  "## Weights {#tuning}",
  "",
  `${PROSE} Mentions \`Foo#weight\`.`,
  "",
];

const split = async (frontmatter: string[], body = BODY): Promise<DocSection[]> =>
  new MarkdownDocSectionSplitter({ maxChunkSize: 2500 }).split(
    "website/docs/page.md",
    ["---", "title: Page", ...frontmatter, "---", "", ...body].join("\n"),
  );
const units = (sections: DocSection[]): DocSection[] => sections.filter((s) => s.codeBinding !== undefined);
const textual = (sections: DocSection[]): DocSection[] => sections.filter((s) => s.codeBinding === undefined);

describe("MarkdownDocSectionSplitter — frontmatter code bindings", () => {
  it("leaves a page without bindings as it was", async () => {
    const sections = await split([]);
    expect(units(sections)).toEqual([]);
    expect(sections.every((s) => s.trackedText === undefined)).toBe(true);
  });

  it("covers binds the whole body, frontmatter outside its lines", async () => {
    const sections = await split(["covers:", "  - src/core/presets/**", "  - Foo#bar"]);
    const [page, ...rest] = units(sections);
    expect(rest).toEqual([]);
    expect(page).toMatchObject({
      headingPath: ["@covers"],
      startLine: 8,
      codeBinding: { targets: ["src/core/presets/**", "Foo#bar"], invalid: [] },
    });
    expect(page?.text).toContain("# Page");
    expect(page?.text).toContain("Mentions `Foo#weight`");
    expect(page?.text).not.toContain("covers:");
    expect(textual(sections).length).toBeGreaterThan(0);
    expect(textual(sections).every((s) => s.trackedText === "")).toBe(true);
  });

  it("accepts a single string, and an empty list as a page that describes no code", async () => {
    expect(units(await split(["covers: src/x.ts"]))[0]?.codeBinding).toEqual({ targets: ["src/x.ts"], invalid: [] });
    expect(units(await split(["covers: []"]))[0]?.codeBinding).toEqual({ targets: [], invalid: [] });
  });

  it("sections binds a heading with its subsections and leaves the rest tracked by text", async () => {
    const sections = await split(["sections:", '  "Hotspots":', "    - HotspotsPreset"]);
    const [unit] = units(sections);
    expect(unit?.headingPath).toEqual(["@covers", "Hotspots"]);
    expect(unit?.text).toContain("## not a heading");
    expect(unit?.text).toContain("Deeper.");
    expect(unit?.text).not.toContain("Foo#weight");
    const tracked = textual(sections)
      .map((s) => s.trackedText ?? s.text)
      .join("\n");
    expect(tracked).toContain("Foo#weight");
    expect(tracked).not.toContain("Foo#hot");
  });

  it("finds a heading by its explicit id and by its text without the id", async () => {
    for (const key of ["tuning", "Weights"]) {
      const [unit] = units(await split(["sections:", `  ${key}: src/w.ts`]));
      expect(unit?.headingPath).toEqual(["@covers", key]);
      expect(unit?.text).toContain("Foo#weight");
    }
  });

  it("reports a heading that matches nothing or twice, and binds no text to it", async () => {
    const missing = await split(["sections:", "  Gone: src/w.ts"]);
    expect(units(missing)[0]?.codeBinding).toEqual({ targets: [], invalid: ["Gone"] });
    expect(textual(missing).every((s) => s.trackedText === undefined)).toBe(true);
    const twice = await split(["sections:", "  Hotspots: src/w.ts"], [...BODY, "## Hotspots", "", PROSE, ""]);
    expect(units(twice)[0]?.codeBinding).toEqual({ targets: [], invalid: ["Hotspots"] });
  });

  it("reports an unreadable covers value and keeps tracking the text", async () => {
    const sections = await split(["covers:", "  a: 1"]);
    expect(units(sections)[0]?.codeBinding).toEqual({ targets: [], invalid: ["covers"] });
    expect(textual(sections).every((s) => s.trackedText === undefined)).toBe(true);
  });

  it("ignores a sections key of someone else's schema and broken YAML", async () => {
    expect(units(await split(["sections: [intro, usage]"]))).toEqual([]);
    expect(units(await split(["covers: [unclosed"]))).toEqual([]);
  });

  it("binds a page too small for the chunker", async () => {
    const sections = await split(["covers: src/x.ts"], ["# T", "", "Tiny."]);
    expect(units(sections)).toHaveLength(1);
  });
});
