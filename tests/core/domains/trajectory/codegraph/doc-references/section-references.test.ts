import { describe, expect, it } from "vitest";

import type { DocSection } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import {
  createDocReferenceResolver,
  DOC_REFERENCE_REVISION,
  extractSectionReferences,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const section = (relPath: string, text: string): DocSection => ({
  relPath,
  headingPath: ["Guide", "Billing"],
  startLine: 10,
  endLine: 20,
  text,
});
const at = { sectionStart: 10, sectionEnd: 20, headingPath: ["Guide", "Billing"] };

describe("extractSectionReferences", () => {
  const resolver = createDocReferenceResolver({
    symbols: [
      { symbolId: "Billing::Charge#perform", shortName: "perform", relPath: "app/billing/charge.rb", startLine: 5 },
      { symbolId: "Bench", shortName: "Bench", relPath: "tests/fixtures/bench.ts", startLine: 1 },
    ],
    filePaths: ["docs/guide.md", "docs/sub/a.md", "src/core/x.ts"],
  });

  it("emits accepted edges, deduplicated, with the section's location", () => {
    const text =
      "Calls `Billing::Charge#perform` and `Billing::Charge#perform` again.\n" +
      "See [guide](../guide.md), [self](./a.md) and src/core/x.ts.";
    const { edges } = extractSectionReferences(section("docs/sub/a.md", text), resolver);
    expect(edges).toEqual([
      {
        docRelPath: "docs/sub/a.md",
        ...at,
        kind: "link",
        mention: "../guide.md",
        targetSymbolId: null,
        targetRelPath: "docs/guide.md",
        resolution: "exact",
      },
      {
        docRelPath: "docs/sub/a.md",
        ...at,
        kind: "link",
        mention: "src/core/x.ts",
        targetSymbolId: null,
        targetRelPath: "src/core/x.ts",
        resolution: "exact",
      },
      {
        docRelPath: "docs/sub/a.md",
        ...at,
        kind: "symbol",
        mention: "Billing::Charge#perform",
        targetSymbolId: "Billing::Charge#perform",
        targetRelPath: "app/billing/charge.rb",
        resolution: "exact",
      },
    ]);
  });

  it("drops a resolved reference the gates reject without calling it broken", () => {
    const { edges, broken } = extractSectionReferences(section("docs/a.md", "Run `Bench` first."), resolver);
    expect(edges).toEqual([]);
    expect(broken).toEqual([]);
  });

  it("reports path-shaped and qualified mentions that resolve to nothing as broken", () => {
    const text =
      "Moved: [old](./gone.md), lib/nope/y.ts and `Missing::Thing`; `Missing::Thing` twice.\n" +
      "Not broken: `NoSuchHelper`, `created_on`, [site](https://x.y/z), [top](#here), <https://a.b/c>.";
    const { edges, broken } = extractSectionReferences(section("docs/sub/a.md", text), resolver);
    expect(edges).toEqual([]);
    expect(broken).toEqual([
      { docRelPath: "docs/sub/a.md", ...at, kind: "link", mention: "./gone.md" },
      { docRelPath: "docs/sub/a.md", ...at, kind: "link", mention: "lib/nope/y.ts" },
      { docRelPath: "docs/sub/a.md", ...at, kind: "symbol", mention: "Missing::Thing" },
    ]);
  });

  it("never calls a bare markdown link target that is not path-shaped broken", () => {
    const { broken } = extractSectionReferences(section("docs/a.md", "[see](somewhere)"), resolver);
    expect(broken).toEqual([]);
  });

  it("hands every candidate to the uniqueness gate for an ambiguous mention", () => {
    const ambiguous = createDocReferenceResolver({
      symbols: [
        { symbolId: "Pdf#renderPdf", shortName: "renderPdf", relPath: "app/services/billing/a.ts", startLine: 1 },
        { symbolId: "Print#renderPdf", shortName: "renderPdf", relPath: "app/services/billing/b.ts", startLine: 1 },
        { symbolId: "Shared#renderCsv", shortName: "renderCsv", relPath: "app/services/billing/c.ts", startLine: 1 },
        { symbolId: "Other#renderCsv", shortName: "renderCsv", relPath: "app/models/d.ts", startLine: 1 },
      ],
      filePaths: [],
    });
    const { edges } = extractSectionReferences(
      section("app/services/billing/docs/a.md", "`renderPdf` and `renderCsv`"),
      ambiguous,
    );
    expect(edges.map((e) => [e.mention, e.targetSymbolId, e.resolution])).toEqual([
      ["renderCsv", "Shared#renderCsv", "ambiguous"],
    ]);
  });

  it("exposes the revision the builder stamps", () => {
    expect(DOC_REFERENCE_REVISION).toBe(1);
  });
});
