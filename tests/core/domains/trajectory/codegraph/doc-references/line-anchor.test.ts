/**
 * Line anchors (bd tea-rags-mcp-bwilt.2): a link `file.ts#L40-58` cites a line
 * range, not the whole file. `parseLineAnchor` reads the anchor, and
 * `coveringSymbolsOf` picks the innermost definitions the range intersects —
 * the lines target is stamped against their bodies, and against the file when
 * nothing covers the range.
 */
import { describe, expect, it } from "vitest";

import type { SymbolDefinition, SymbolDefinitionKind } from "../../../../../../src/core/contracts/types/codegraph.js";
import {
  coveringSymbolsOf,
  parseLineAnchor,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/line-anchor.js";

const def = (
  fqName: string,
  startLine: number | undefined,
  endLine: number | undefined,
  symbolKind?: SymbolDefinitionKind,
): SymbolDefinition => ({
  symbolId: fqName,
  fqName,
  shortName: fqName.split(/::|\.|#/u).pop() ?? fqName,
  relPath: "src/a.ts",
  scope: fqName.split(/::|\.|#/u).slice(0, -1),
  ...(startLine === undefined ? {} : { startLine }),
  ...(endLine === undefined ? {} : { endLine }),
  ...(symbolKind === undefined ? {} : { symbolKind }),
});

const ids = (defs: readonly SymbolDefinition[]): string[] => defs.map((d) => d.symbolId);

describe("parseLineAnchor", () => {
  it.each([
    ["L40", { startLine: 40, endLine: 40 }],
    ["L40-58", { startLine: 40, endLine: 58 }],
    ["L40-L58", { startLine: 40, endLine: 58 }],
    ["#L40", { startLine: 40, endLine: 40 }],
    ["#L40-L58", { startLine: 40, endLine: 58 }],
    ["L7-7", { startLine: 7, endLine: 7 }],
  ])("parses %s", (anchor, expected) => {
    expect(parseLineAnchor(anchor)).toEqual(expected);
  });

  it.each([
    ["lowercase l", "l40"],
    ["zero start", "L0"],
    ["zero end", "L0-5"],
    ["reversed range", "L58-40"],
    ["leading zero", "L040"],
    ["empty number", "L"],
    ["open range", "L40-"],
    ["trailing text", "L40x"],
    ["column suffix", "L40C3"],
    ["section heading", "section"],
    ["heading starting with L", "Lists"],
    ["inner whitespace", "L40 - 58"],
    ["empty", ""],
  ])("rejects a %s (%s)", (_label, anchor) => {
    expect(parseLineAnchor(anchor)).toBeUndefined();
  });

  it("answers undefined for a link without an anchor", () => {
    expect(parseLineAnchor(undefined)).toBeUndefined();
    expect(parseLineAnchor(null)).toBeUndefined();
  });
});

describe("coveringSymbolsOf", () => {
  // class Svc L10-60 { a() L12-20; b() L21-30 (adjacent to a); gap L31-34; class Inner L35-55 { c() L40-50 } };
  // free() L70-80
  const definitions = [
    def("Svc", 10, 60, "class"),
    def("Svc#a", 12, 20, "method"),
    def("Svc#b", 21, 30, "method"),
    def("Svc.Inner", 35, 55, "class"),
    def("Svc.Inner#c", 40, 50, "method"),
    def("free", 70, 80, "function"),
  ];

  it("covers a range inside one method with that method, not its class", () => {
    expect(ids(coveringSymbolsOf(definitions, { startLine: 14, endLine: 16 }))).toEqual(["Svc#a"]);
  });

  it("covers a range spanning two adjacent methods with both, dropping the class", () => {
    expect(ids(coveringSymbolsOf(definitions, { startLine: 18, endLine: 25 }))).toEqual(["Svc#a", "Svc#b"]);
  });

  it("covers a range in a class gap with the class", () => {
    expect(ids(coveringSymbolsOf(definitions, { startLine: 32, endLine: 32 }))).toEqual(["Svc"]);
  });

  it("keeps the class beside a method when the range also touches a class-gap line", () => {
    expect(ids(coveringSymbolsOf(definitions, { startLine: 28, endLine: 33 }))).toEqual(["Svc", "Svc#b"]);
    // header lines of the class before its first method
    expect(ids(coveringSymbolsOf(definitions, { startLine: 10, endLine: 13 }))).toEqual(["Svc", "Svc#a"]);
  });

  it("keeps a nested class beside its method when the range touches the nested-class gap", () => {
    expect(ids(coveringSymbolsOf(definitions, { startLine: 38, endLine: 42 }))).toEqual(["Svc.Inner", "Svc.Inner#c"]);
  });

  it("keeps the outer class and drops a nested class its own method fully covers", () => {
    // class Outer L1-20 { gap L1-4; class Nested L5-15 { m() L5-12 } }
    const nested = [def("Outer", 1, 20, "class"), def("Outer.Nested", 5, 15, "class"), def("Outer.Nested#m", 5, 12)];
    expect(ids(coveringSymbolsOf(nested, { startLine: 3, endLine: 8 }))).toEqual(["Outer", "Outer.Nested#m"]);
  });

  it("keeps outer class, nested class and method when each level has an uncovered line", () => {
    expect(ids(coveringSymbolsOf(definitions, { startLine: 33, endLine: 41 }))).toEqual([
      "Svc",
      "Svc.Inner",
      "Svc.Inner#c",
    ]);
  });

  it("chooses the innermost method of a nested class", () => {
    expect(ids(coveringSymbolsOf(definitions, { startLine: 42, endLine: 44 }))).toEqual(["Svc.Inner#c"]);
  });

  it("covers a nested-class gap with the nested class, not the outer one", () => {
    expect(ids(coveringSymbolsOf(definitions, { startLine: 36, endLine: 38 }))).toEqual(["Svc.Inner"]);
  });

  it("treats boundary lines as intersecting (inclusive ranges)", () => {
    expect(ids(coveringSymbolsOf(definitions, { startLine: 20, endLine: 22 }))).toEqual(["Svc#a", "Svc#b"]);
  });

  it("returns [] when no definition covers the range (file fallback)", () => {
    expect(coveringSymbolsOf(definitions, { startLine: 1, endLine: 9 })).toEqual([]);
    expect(coveringSymbolsOf(definitions, { startLine: 62, endLine: 68 })).toEqual([]);
  });

  it("returns [] for a range past EOF", () => {
    expect(coveringSymbolsOf(definitions, { startLine: 900, endLine: 950 })).toEqual([]);
  });

  it("returns [] over no definitions", () => {
    expect(coveringSymbolsOf([], { startLine: 1, endLine: 5 })).toEqual([]);
  });

  it("ignores definitions without a line range", () => {
    const withUnlined = [...definitions, def("Svc#legacy", undefined, undefined, "method")];
    expect(ids(coveringSymbolsOf(withUnlined, { startLine: 14, endLine: 16 }))).toEqual(["Svc#a"]);
  });

  it("keeps two definitions sharing one exact range", () => {
    const twins = [def("A", 5, 9, "module"), def("A.B", 5, 9, "class")];
    expect(ids(coveringSymbolsOf(twins, { startLine: 6, endLine: 6 }))).toEqual(["A", "A.B"]);
  });

  it("orders the result by start line regardless of input order", () => {
    const reversed = [...definitions].reverse();
    expect(ids(coveringSymbolsOf(reversed, { startLine: 18, endLine: 25 }))).toEqual(["Svc#a", "Svc#b"]);
  });
});
