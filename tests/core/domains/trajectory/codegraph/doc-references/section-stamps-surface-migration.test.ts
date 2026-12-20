/**
 * Surface and lines keys on the stamp side (bd tea-rags-mcp-bwilt.2, spec §2,
 * §5, §7).
 *
 * Invariants under test:
 *   - `docSectionTargets` emits the surface key for a symbol edge of a type
 *     kind (class, interface, enum, type_alias, module), the symbol key for any
 *     other kind and for an unknown kind, and the lines key for an anchored
 *     file link;
 *   - `stampDocSections`, for an unchanged section's surface key with no stored
 *     stamp: (a) a clean prior symbol stamp → the current surface hash, the
 *     ack survives; (b) a dirty prior stamp or a sentinel → the baseline;
 *     (c) no prior symbol stamp → the baseline;
 *   - an edited section stamps current, a new section goes to the baseline
 *     (existing rules), and a stored surface stamp carries over;
 *   - a lines key follows the same rule against the prior `file\0P` stamp.
 */
import { describe, expect, it } from "vitest";

import type { DocSectionTargetStamp } from "../../../../../../src/core/contracts/types/codegraph-storage.js";
import type { SymbolDefinitionKind } from "../../../../../../src/core/contracts/types/codegraph.js";
import type { DocSection } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import type { DocSectionReferenceEdge } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/section-references.js";
import {
  docSectionTargets,
  stampDocSections,
  type DocSectionTargets,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/section-stamps.js";
import { encodeDocTargetKey } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-key.js";

const DOC = "docs/a.md";
const CODE = "src/svc.ts";
const SYMBOL = encodeDocTargetKey({ kind: "symbol", relPath: CODE, symbolId: "Svc" });
const SURFACE = encodeDocTargetKey({ kind: "surface", relPath: CODE, symbolId: "Svc" });
const FILE = encodeDocTargetKey({ kind: "file", relPath: CODE });
const LINES = encodeDocTargetKey({ kind: "lines", relPath: CODE, startLine: 3, endLine: 5 });
const SENTINEL = "historical\u00002026-01-01";

const current = new Map([
  [SYMBOL, "body-now"],
  [SURFACE, "surface-now"],
  [FILE, "file-now"],
  [LINES, "lines-now"],
]);
const hashOf = (key: string): string | undefined => current.get(key);

const section = (targetKeys: string[], sectionTextHash = "s1"): DocSectionTargets => ({
  headingPath: ["A"],
  sectionOrdinal: 0,
  sectionTextHash,
  targetKeys,
});
const stamp = (targetKey: string, stampedHash: string, sectionTextHash = "s1"): DocSectionTargetStamp => ({
  docRelPath: DOC,
  headingPath: ["A"],
  sectionOrdinal: 0,
  sectionTextHash,
  targetKey,
  stampedHash,
});
const baselined = (_section: DocSectionTargets, targetKey: string): string => `baseline:${targetKey}`;
const stampsOf = (sections: DocSectionTargets[], previous: DocSectionTargetStamp[]) =>
  stampDocSections(DOC, sections, previous, hashOf, baselined);

describe("stampDocSections — surface key migration (spec §7)", () => {
  it("(a) a clean prior symbol stamp → the current surface hash, the ack survives", () => {
    expect(stampsOf([section([SURFACE])], [stamp(SYMBOL, "body-now")])).toEqual([stamp(SURFACE, "surface-now")]);
  });

  it("(b) a dirty prior symbol stamp → the historical baseline", () => {
    expect(stampsOf([section([SURFACE])], [stamp(SYMBOL, "body-old")])).toEqual([
      stamp(SURFACE, `baseline:${SURFACE}`),
    ]);
  });

  it("(b) a sentinel prior symbol stamp → the historical baseline", () => {
    expect(stampsOf([section([SURFACE])], [stamp(SYMBOL, SENTINEL)])).toEqual([stamp(SURFACE, `baseline:${SURFACE}`)]);
  });

  it("(c) no prior symbol stamp on a carried section → the historical baseline", () => {
    expect(stampsOf([section([SURFACE])], [stamp(FILE, "file-now")])).toEqual([stamp(SURFACE, `baseline:${SURFACE}`)]);
  });

  it("near miss: a prior stamp of ANOTHER symbol never counts as the surface's prior", () => {
    const other = encodeDocTargetKey({ kind: "symbol", relPath: CODE, symbolId: "Other" });
    expect(stampsOf([section([SURFACE])], [stamp(other, "body-now")])).toEqual([stamp(SURFACE, `baseline:${SURFACE}`)]);
  });

  it("an edited section stamps the surface current, whatever the prior symbol stamp says", () => {
    expect(stampsOf([section([SURFACE], "s2")], [stamp(SYMBOL, "body-old")])).toEqual([
      stamp(SURFACE, "surface-now", "s2"),
    ]);
  });

  it("a new section goes to the baseline", () => {
    expect(stampsOf([section([SURFACE])], [])).toEqual([stamp(SURFACE, `baseline:${SURFACE}`)]);
  });

  it("a stored surface stamp carries over, dirty or not", () => {
    expect(stampsOf([section([SURFACE])], [stamp(SURFACE, "surface-old")])).toEqual([stamp(SURFACE, "surface-old")]);
  });

  it("without a baseline, (b) and (c) stamp current, as a new section does today", () => {
    expect(stampDocSections(DOC, [section([SURFACE])], [stamp(SYMBOL, "body-old")], hashOf)).toEqual([
      stamp(SURFACE, "surface-now"),
    ]);
  });
});

describe("stampDocSections — lines key migration (spec §7)", () => {
  it("a clean prior file stamp → the current lines hash", () => {
    expect(stampsOf([section([LINES])], [stamp(FILE, "file-now")])).toEqual([stamp(LINES, "lines-now")]);
  });

  it("a dirty prior file stamp → the historical baseline", () => {
    expect(stampsOf([section([LINES])], [stamp(FILE, "file-old")])).toEqual([stamp(LINES, `baseline:${LINES}`)]);
  });

  it("no prior file stamp → the historical baseline", () => {
    expect(stampsOf([section([LINES])], [stamp(SYMBOL, "body-now")])).toEqual([stamp(LINES, `baseline:${LINES}`)]);
  });

  it("near miss: a plain file key with no stored stamp on a carried section still stamps current", () => {
    expect(stampsOf([section([FILE])], [stamp(SYMBOL, "body-now")])).toEqual([stamp(FILE, "file-now")]);
  });
});

describe("docSectionTargets — key kinds", () => {
  const docSection: DocSection = { relPath: DOC, headingPath: ["A"], startLine: 1, endLine: 3, text: "x" };
  const symbolEdge = (symbolId: string): DocSectionReferenceEdge => ({
    docRelPath: DOC,
    sectionStart: 1,
    sectionEnd: 3,
    headingPath: ["A"],
    kind: "symbol",
    mention: symbolId,
    targetSymbolId: symbolId,
    targetRelPath: CODE,
    resolution: "exact",
  });
  const linkEdge = (lineRange?: { startLine: number; endLine: number }): DocSectionReferenceEdge => ({
    docRelPath: DOC,
    sectionStart: 1,
    sectionEnd: 3,
    headingPath: ["A"],
    kind: "link",
    mention: `../${CODE}`,
    targetSymbolId: null,
    targetRelPath: CODE,
    resolution: "exact",
    ...(lineRange ? { lineRange } : {}),
  });
  const kinds: Record<string, SymbolDefinitionKind> = {
    Svc: "class",
    Shape: "interface",
    Color: "enum",
    Alias: "type_alias",
    Ns: "module",
    "Svc#run": "method",
    helper: "function",
  };
  const kindOf = (relPath: string, symbolId: string): SymbolDefinitionKind | undefined =>
    relPath === CODE ? kinds[symbolId] : undefined;
  const keysOf = (edges: DocSectionReferenceEdge[]) =>
    docSectionTargets([{ section: docSection, edges }], () => true, kindOf)[0]?.targetKeys;

  it.each(["Svc", "Shape", "Color", "Alias", "Ns"])("a %s mention (type kind) emits the surface key", (symbolId) => {
    expect(keysOf([symbolEdge(symbolId)])).toEqual([encodeDocTargetKey({ kind: "surface", relPath: CODE, symbolId })]);
  });

  it.each(["Svc#run", "helper", "Unknown"])(
    "a %s mention (non-type or unknown kind) emits the symbol key",
    (symbolId) => {
      expect(keysOf([symbolEdge(symbolId)])).toEqual([encodeDocTargetKey({ kind: "symbol", relPath: CODE, symbolId })]);
    },
  );

  it("with no kind lookup every symbol edge keeps the symbol key", () => {
    expect(docSectionTargets([{ section: docSection, edges: [symbolEdge("Svc")] }], () => true)[0]?.targetKeys).toEqual(
      [SYMBOL],
    );
  });

  it("an anchored file link emits the lines key", () => {
    expect(keysOf([linkEdge({ startLine: 3, endLine: 5 })])).toEqual([LINES]);
  });

  it("near miss: an unanchored file link keeps the file key", () => {
    expect(keysOf([linkEdge()])).toEqual([FILE]);
  });

  it("near miss: an anchored link to a non-target (a doc) emits nothing", () => {
    expect(
      docSectionTargets(
        [{ section: docSection, edges: [linkEdge({ startLine: 3, endLine: 5 })] }],
        () => false,
        kindOf,
      )[0]?.targetKeys,
    ).toEqual([]);
  });
});
