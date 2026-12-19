/**
 * Section target stamps (bd tea-rags-mcp-ltqx3, spec decision 4).
 *
 * Invariants under test:
 *   - unchanged section text keeps its stored stamps for the targets it still
 *     cites, drops the rest, and stamps a newly cited target with its current
 *     hash;
 *   - changed or new section text stamps every cited target with its current
 *     hash;
 *   - identity is `(headingPath, sectionOrdinal)`, never a line range;
 *   - a target without a current hash gets no new stamp.
 */
import { describe, expect, it } from "vitest";

import type {
  DocReferenceEdgeRow,
  DocSectionTargetStamp,
} from "../../../../../../src/core/contracts/types/codegraph-storage.js";
import type { DocSection } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import {
  docSectionTargets,
  stampDocSections,
  type DocSectionTargets,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/section-stamps.js";
import { encodeDocTargetKey } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-key.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const DOC = "docs/a.md";
const current = new Map([
  ["t1", "h1-now"],
  ["t2", "h2-now"],
  ["t3", "h3-now"],
]);
const hashOf = (key: string): string | undefined => current.get(key);

const section = (
  headingPath: string[],
  sectionTextHash: string,
  targetKeys: string[],
  sectionOrdinal = 0,
): DocSectionTargets => ({ headingPath, sectionOrdinal, sectionTextHash, targetKeys });
const stamp = (
  headingPath: string[],
  sectionTextHash: string,
  targetKey: string,
  stampedHash: string,
  sectionOrdinal = 0,
): DocSectionTargetStamp => ({ docRelPath: DOC, headingPath, sectionOrdinal, sectionTextHash, targetKey, stampedHash });

describe("stampDocSections", () => {
  it("a new section stamps every cited target with its current hash", () => {
    expect(stampDocSections(DOC, [section(["A"], "s1", ["t1", "t2"])], [], hashOf)).toEqual([
      stamp(["A"], "s1", "t1", "h1-now"),
      stamp(["A"], "s1", "t2", "h2-now"),
    ]);
  });

  it("an unchanged section keeps its stored stamps — drift survives re-extraction", () => {
    const previous = [stamp(["A"], "s1", "t1", "h1-old"), stamp(["A"], "s1", "t2", "h2-old")];
    expect(stampDocSections(DOC, [section(["A"], "s1", ["t1", "t2"])], previous, hashOf)).toEqual(previous);
  });

  it("an unchanged section drops targets it no longer cites and stamps new ones current", () => {
    const previous = [stamp(["A"], "s1", "t1", "h1-old"), stamp(["A"], "s1", "t2", "h2-old")];
    expect(stampDocSections(DOC, [section(["A"], "s1", ["t1", "t3"])], previous, hashOf)).toEqual([
      stamp(["A"], "s1", "t1", "h1-old"),
      stamp(["A"], "s1", "t3", "h3-now"),
    ]);
  });

  it("a changed section restamps every cited target — the implicit acknowledgement", () => {
    const previous = [stamp(["A"], "s1", "t1", "h1-old")];
    expect(stampDocSections(DOC, [section(["A"], "s2", ["t1"])], previous, hashOf)).toEqual([
      stamp(["A"], "s2", "t1", "h1-now"),
    ]);
  });

  it("an edit in one section leaves its neighbour's stale stamps alone", () => {
    const previous = [stamp(["A"], "s1", "t1", "h1-old"), stamp(["B"], "b1", "t2", "h2-old")];
    expect(
      stampDocSections(DOC, [section(["A"], "s1", ["t1"]), section(["B"], "b2", ["t2"])], previous, hashOf),
    ).toEqual([stamp(["A"], "s1", "t1", "h1-old"), stamp(["B"], "b2", "t2", "h2-now")]);
  });

  it("identifies sections by heading path and ordinal", () => {
    const previous = [stamp(["A"], "s1", "t1", "h1-old", 0), stamp(["A"], "s2", "t1", "h1-old", 1)];
    const out = stampDocSections(
      DOC,
      [section(["A"], "s1", ["t1"], 0), section(["A"], "s2-edited", ["t1"], 1)],
      previous,
      hashOf,
    );
    expect(out).toEqual([stamp(["A"], "s1", "t1", "h1-old", 0), stamp(["A"], "s2-edited", "t1", "h1-now", 1)]);
  });

  it("a cited target without a current hash gets no new stamp, a carried one keeps its own", () => {
    const previous = [stamp(["A"], "s1", "gone", "g-old")];
    expect(stampDocSections(DOC, [section(["A"], "s1", ["gone", "missing"])], previous, hashOf)).toEqual(previous);
    expect(stampDocSections(DOC, [section(["B"], "b1", ["missing"])], [], hashOf)).toEqual([]);
  });

  it("asks for the current hash of a carried target too, so every cited target is tracked", () => {
    const asked: string[] = [];
    const previous = [stamp(["A"], "s1", "t1", "h1-old")];
    stampDocSections(DOC, [section(["A"], "s1", ["t1"])], previous, (key) => {
      asked.push(key);
      return current.get(key);
    });
    expect(asked).toEqual(["t1"]);
  });

  it("deduplicates a target a section cites twice", () => {
    expect(stampDocSections(DOC, [section(["A"], "s1", ["t1", "t1"])], [], hashOf)).toEqual([
      stamp(["A"], "s1", "t1", "h1-now"),
    ]);
  });
});

describe("docSectionTargets", () => {
  const docSection = (headingPath: string[], text: string): DocSection => ({
    relPath: DOC,
    headingPath,
    startLine: 1,
    endLine: 1,
    text,
  });
  const edge = (targetSymbolId: string | null, targetRelPath: string): DocReferenceEdgeRow => ({
    docRelPath: DOC,
    sectionStart: 1,
    sectionEnd: 1,
    headingPath: [],
    kind: targetSymbolId === null ? "link" : "symbol",
    mention: targetSymbolId ?? targetRelPath,
    targetSymbolId,
    targetRelPath,
    resolution: "exact",
  });

  it("numbers same-heading sections, hashes their text and keys their drift targets", () => {
    const out = docSectionTargets(
      [
        { section: docSection(["A"], "one"), edges: [edge("X#run", "src/x.ts"), edge(null, "src/y.ts")] },
        { section: docSection(["B"], "two"), edges: [edge(null, "docs/other.md"), edge(null, "src")] },
        { section: docSection(["A"], "three"), edges: [] },
      ],
      (relPath) => relPath === "src/y.ts",
    );
    expect(out).toEqual([
      {
        headingPath: ["A"],
        sectionOrdinal: 0,
        sectionTextHash: fileContentHash("one"),
        targetKeys: [
          encodeDocTargetKey({ kind: "symbol", relPath: "src/x.ts", symbolId: "X#run" }),
          encodeDocTargetKey({ kind: "file", relPath: "src/y.ts" }),
        ],
      },
      { headingPath: ["B"], sectionOrdinal: 0, sectionTextHash: fileContentHash("two"), targetKeys: [] },
      { headingPath: ["A"], sectionOrdinal: 1, sectionTextHash: fileContentHash("three"), targetKeys: [] },
    ]);
  });
});
