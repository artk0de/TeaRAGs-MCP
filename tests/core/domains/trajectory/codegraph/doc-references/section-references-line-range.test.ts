/**
 * Line-anchored links on the extraction side (bd tea-rags-mcp-bwilt.2, spec
 * §5): an accepted file link whose anchor is a line anchor carries the parsed
 * range on the in-memory edge, so stamping keys it as a lines target. No
 * stored column changes: the range rides in memory only.
 */
import { describe, expect, it } from "vitest";

import type { DocSection } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import {
  createDocReferenceResolver,
  DOC_REFERENCE_REVISION,
  extractSectionReferences,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const section = (text: string): DocSection => ({
  relPath: "docs/guide.md",
  headingPath: ["Guide"],
  startLine: 1,
  endLine: 5,
  text,
});
const resolver = createDocReferenceResolver({
  symbols: [],
  filePaths: ["docs/guide.md", "src/svc.ts", "src/dir/x.ts"],
});
const linkEdges = (text: string) =>
  extractSectionReferences(section(text), resolver).edges.filter((e) => e.kind === "link");

describe("extractSectionReferences — line anchors", () => {
  it.each([
    ["[svc](../src/svc.ts#L40)", { startLine: 40, endLine: 40 }],
    ["[svc](../src/svc.ts#L40-58)", { startLine: 40, endLine: 58 }],
    ["[svc](../src/svc.ts#L40-L58)", { startLine: 40, endLine: 58 }],
  ])("%s carries its line range", (text, lineRange) => {
    expect(linkEdges(text).map((e) => [e.targetRelPath, e.lineRange])).toEqual([["src/svc.ts", lineRange]]);
  });

  it.each(["[svc](../src/svc.ts)", "[svc](../src/svc.ts#usage)", "[svc](../src/svc.ts#L58-40)"])(
    "near miss: %s carries no line range",
    (text) => {
      const edges = linkEdges(text);
      expect(edges.map((e) => e.targetRelPath)).toEqual(["src/svc.ts"]);
      expect(edges[0]).not.toHaveProperty("lineRange");
    },
  );

  it("two anchors of one file stay two edges", () => {
    expect(linkEdges("[a](../src/svc.ts#L1-3) and [b](../src/svc.ts#L7)").map((e) => e.lineRange)).toEqual([
      { startLine: 1, endLine: 3 },
      { startLine: 7, endLine: 7 },
    ]);
  });

  it("revision 11 makes every doc re-extract once into surface and lines keys", () => {
    expect(DOC_REFERENCE_REVISION).toBe(11);
  });
});
