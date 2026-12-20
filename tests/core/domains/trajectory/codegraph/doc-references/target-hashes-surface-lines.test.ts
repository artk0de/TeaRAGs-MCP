/**
 * Surface and lines target hashes (bd tea-rags-mcp-bwilt.2, spec §1, §5).
 *
 * Invariants under test:
 *   - a surface key hashes `memberSurfaceHash(MemberSurfaceIndex#linesOf)`: a
 *     member body edit keeps it, a member header edit moves it;
 *   - a surface key whose id is no longer a type kind falls back to the
 *     symbol body hash; with no definition at all it has no hash;
 *   - a lines key hashes the bodies of the innermost covering definitions,
 *     falls back to the file content hash when nothing covers the range and
 *     when the range runs past the file's last line (wholly or partly);
 *   - `refreshChangedFiles` recomputes a stored lines / surface key after a
 *     code edit, with no doc re-extraction;
 *   - a full rebuild (fresh table) and an incremental refresh agree;
 *   - every directory and surface hash computed leaves its snapshot lines in
 *     `takeSnapshots`, a file / symbol / lines hash leaves none;
 *   - `definitionRanges` of a surface key is the surface's blame ranges, of a
 *     lines key the covering ranges, and `undefined` on the file fallback.
 */
import { describe, expect, it } from "vitest";

import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import { DirectoryMembershipIndex } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/directory-membership.js";
import {
  memberSurfaceHash,
  MemberSurfaceIndex,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/member-surface.js";
import {
  DocTargetHashes,
  symbolBodyHash,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-body-hash.js";
import { encodeDocTargetKey } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-key.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const FILE = "src/svc.ts";
const SOURCE = [
  "export class Svc {", // 1
  "  private count = 0;", // 2
  "  run(a: number): number {", // 3
  "    return a + 1;", // 4
  "  }", // 5
  "}", // 6
  "export function helper() {", // 7
  "  return 2;", // 8
  "}", // 9
  "", // trailing newline
].join("\n");

const row = (
  symbolId: string,
  symbolKind: SymbolDefinition["symbolKind"],
  startLine: number,
  endLine: number,
  scope: string[] = [],
): SymbolDefinition => ({
  symbolId,
  fqName: symbolId,
  shortName: symbolId.split(/[#.]/u).at(-1) ?? symbolId,
  relPath: FILE,
  scope,
  startLine,
  endLine,
  symbolKind,
});
const ROWS: SymbolDefinition[] = [
  row("Svc", "class", 1, 6),
  row("Svc#run", "method", 3, 5, ["Svc"]),
  row("helper", "function", 7, 9),
];

const surfaceKey = (symbolId: string): string => encodeDocTargetKey({ kind: "surface", relPath: FILE, symbolId });
const linesKey = (startLine: number, endLine: number): string =>
  encodeDocTargetKey({ kind: "lines", relPath: FILE, startLine, endLine });
const symbolKey = (symbolId: string): string => encodeDocTargetKey({ kind: "symbol", relPath: FILE, symbolId });
const fileKey = encodeDocTargetKey({ kind: "file", relPath: FILE });
const directoryKey = encodeDocTargetKey({ kind: "directory", relPath: "src" });

const hashesOver = (
  text: string,
  options: { symbols?: SymbolDefinition[]; stored?: Map<string, string>; complete?: boolean } = {},
): DocTargetHashes =>
  new DocTargetHashes({
    stored: options.stored ?? new Map(),
    symbols: options.symbols ?? ROWS,
    fileContentHashes: new Map([[FILE, fileContentHash(text)]]),
    fileContentHashesComplete: options.complete ?? true,
    readFile: (relPath) => (relPath === FILE ? text : undefined),
  });

const surfaceHashOf = (text: string, symbols: SymbolDefinition[], symbolId: string): string => {
  const lines = new MemberSurfaceIndex({ definitions: symbols, readFile: () => text }).linesOf(FILE, symbolId);
  if (lines === undefined) throw new Error("fixture: no surface");
  return memberSurfaceHash(lines);
};

describe("DocTargetHashes — surface keys", () => {
  it("hashes a type's member surface, memberSurfaceHash over MemberSurfaceIndex#linesOf", () => {
    expect(hashesOver(SOURCE).hashOf(surfaceKey("Svc"))).toBe(surfaceHashOf(SOURCE, ROWS, "Svc"));
  });

  it("keeps the surface hash on a member body edit and moves it on a member header edit", () => {
    const before = hashesOver(SOURCE).hashOf(surfaceKey("Svc"));
    const bodyEdit = SOURCE.replace("return a + 1;", "return a + 2;");
    expect(hashesOver(bodyEdit).hashOf(surfaceKey("Svc"))).toBe(before);
    const headerEdit = SOURCE.replace("run(a: number): number {", "run(a: string): number {");
    expect(hashesOver(headerEdit).hashOf(surfaceKey("Svc"))).not.toBe(before);
  });

  it("falls back to the symbol body hash when the id is no longer a type kind", () => {
    const asFunction = ROWS.map((def) => (def.symbolId === "Svc" ? { ...def, symbolKind: "function" as const } : def));
    expect(hashesOver(SOURCE, { symbols: asFunction }).hashOf(surfaceKey("Svc"))).toBe(
      symbolBodyHash(SOURCE, [{ startLine: 1, endLine: 6 }]),
    );
  });

  it("has no hash when the id is not defined at all", () => {
    expect(hashesOver(SOURCE).hashOf(surfaceKey("Gone"))).toBeUndefined();
  });

  it("near miss: a symbol key of the same type keeps hashing the whole body", () => {
    const bodyEdit = SOURCE.replace("return a + 1;", "return a + 2;");
    expect(hashesOver(bodyEdit).hashOf(symbolKey("Svc"))).not.toBe(hashesOver(SOURCE).hashOf(symbolKey("Svc")));
  });

  it("returns the surface's blame ranges from definitionRanges", () => {
    const expected = new MemberSurfaceIndex({ definitions: ROWS, readFile: () => SOURCE }).rangesOf(FILE, "Svc");
    expect(hashesOver(SOURCE).definitionRanges(surfaceKey("Svc"))).toEqual(expected);
  });

  it("returns the body ranges from definitionRanges after a kind change", () => {
    const asFunction = ROWS.map((def) => (def.symbolId === "Svc" ? { ...def, symbolKind: "function" as const } : def));
    expect(hashesOver(SOURCE, { symbols: asFunction }).definitionRanges(surfaceKey("Svc"))).toEqual([
      { startLine: 1, endLine: 6 },
    ]);
  });
});

describe("DocTargetHashes — lines keys", () => {
  it("hashes the bodies of the innermost covering definitions", () => {
    expect(hashesOver(SOURCE).hashOf(linesKey(4, 4))).toBe(symbolBodyHash(SOURCE, [{ startLine: 3, endLine: 5 }]));
  });

  it("covers both a class gap line and a method when the range touches both", () => {
    expect(hashesOver(SOURCE).hashOf(linesKey(2, 4))).toBe(
      symbolBodyHash(SOURCE, [
        { startLine: 1, endLine: 6 },
        { startLine: 3, endLine: 5 },
      ]),
    );
  });

  it("falls back to the file content hash when nothing covers the range", () => {
    const noRows = hashesOver(SOURCE, { symbols: [] });
    expect(noRows.hashOf(linesKey(2, 3))).toBe(fileContentHash(SOURCE));
  });

  it("falls back to the file content hash when the range lies wholly past the last line", () => {
    expect(hashesOver(SOURCE).hashOf(linesKey(40, 58))).toBe(fileContentHash(SOURCE));
  });

  it("falls back to the file content hash when the range runs partly past the last line", () => {
    expect(hashesOver(SOURCE).hashOf(linesKey(8, 12))).toBe(fileContentHash(SOURCE));
  });

  it("near miss: a range ending exactly on the last line is not past EOF", () => {
    expect(hashesOver(SOURCE).hashOf(linesKey(8, 9))).toBe(symbolBodyHash(SOURCE, [{ startLine: 7, endLine: 9 }]));
  });

  it("returns the covering ranges from definitionRanges, undefined on the file fallback", () => {
    const hashes = hashesOver(SOURCE);
    expect(hashes.definitionRanges(linesKey(4, 4))).toEqual([{ startLine: 3, endLine: 5 }]);
    expect(hashes.definitionRanges(linesKey(40, 58))).toBeUndefined();
  });

  it("has no hash when the file is gone from a complete map", () => {
    const hashes = new DocTargetHashes({
      stored: new Map(),
      symbols: ROWS,
      fileContentHashes: new Map(),
      fileContentHashesComplete: true,
      readFile: () => SOURCE,
    });
    expect(hashes.hashOf(linesKey(4, 4))).toBeUndefined();
  });
});

describe("DocTargetHashes — incremental recompute", () => {
  const edited = [
    "// a new first line shifts everything down",
    ...SOURCE.split("\n").map((line) => line.replace("return a + 1;", "return a * 3;")),
  ].join("\n");
  const shiftedRows: SymbolDefinition[] = [
    row("Svc", "class", 2, 7),
    row("Svc#run", "method", 4, 6, ["Svc"]),
    row("helper", "function", 8, 10),
  ];

  it("recomputes a stored lines key after a code edit, with no doc re-extraction", () => {
    const first = hashesOver(SOURCE);
    const linesHash = first.hashOf(linesKey(4, 4));
    const stored = new Map(first.takeWrite().rows.map((r) => [r.targetKey, r.targetHash]));
    expect(stored.get(linesKey(4, 4))).toBe(linesHash);

    const next = hashesOver(edited, { symbols: shiftedRows, stored });
    next.refreshChangedFiles();
    // Line 4 is now the method header line: the covering set follows the current ranges.
    expect(next.hashOf(linesKey(4, 4))).toBe(symbolBodyHash(edited, [{ startLine: 4, endLine: 6 }]));
    expect(next.takeWrite().rows.map((r) => r.targetKey)).toEqual(expect.arrayContaining([linesKey(4, 4), fileKey]));
  });

  it("recomputes a stored surface key after a code edit", () => {
    const first = hashesOver(SOURCE);
    first.hashOf(surfaceKey("Svc"));
    const stored = new Map(first.takeWrite().rows.map((r) => [r.targetKey, r.targetHash]));
    const headerEdit = SOURCE.replace("run(a: number)", "run(a: string)");
    const next = hashesOver(headerEdit, { stored });
    next.refreshChangedFiles();
    expect(next.takeWrite().rows.find((r) => r.targetKey === surfaceKey("Svc"))?.targetHash).toBe(
      surfaceHashOf(headerEdit, ROWS, "Svc"),
    );
  });

  it("a full rebuild and an incremental refresh produce the same hash map", () => {
    const keys = [surfaceKey("Svc"), linesKey(4, 4), linesKey(2, 4), linesKey(40, 58), symbolKey("helper")];
    const first = hashesOver(SOURCE);
    for (const key of keys) first.hashOf(key);
    const stored = new Map(first.takeWrite().rows.map((r) => [r.targetKey, r.targetHash]));

    const incremental = hashesOver(edited, { symbols: shiftedRows, stored });
    incremental.refreshChangedFiles();
    const rebuilt = hashesOver(edited, { symbols: shiftedRows });
    for (const key of keys) expect(incremental.hashOf(key), key).toBe(rebuilt.hashOf(key));
  });
});

describe("DocTargetHashes#takeSnapshots", () => {
  it("carries the lines of every surface and directory hash computed, once each", () => {
    const hashes = hashesOver(SOURCE);
    const surfaceHash = hashes.hashOf(surfaceKey("Svc"));
    const directoryHash = hashes.hashOf(directoryKey);
    hashes.hashOf(surfaceKey("Svc"));
    const surfaceLines = new MemberSurfaceIndex({ definitions: ROWS, readFile: () => SOURCE }).linesOf(FILE, "Svc");
    const directoryLines = new DirectoryMembershipIndex({
      filePaths: [FILE],
      symbols: ROWS,
      isDocFile: () => false,
    }).linesOf("src");
    expect(hashes.takeSnapshots()).toEqual([
      { hash: surfaceHash, lines: surfaceLines },
      { hash: directoryHash, lines: directoryLines },
    ]);
    expect(hashes.takeSnapshots()).toEqual([]);
  });

  it("near miss: file, symbol and lines hashes leave no snapshot", () => {
    const hashes = hashesOver(SOURCE);
    hashes.hashOf(fileKey);
    hashes.hashOf(symbolKey("helper"));
    hashes.hashOf(linesKey(4, 4));
    expect(hashes.takeSnapshots()).toEqual([]);
  });

  it("a surface that fell back to a body hash leaves no snapshot", () => {
    const asFunction = ROWS.map((def) => (def.symbolId === "Svc" ? { ...def, symbolKind: "function" as const } : def));
    const hashes = hashesOver(SOURCE, { symbols: asFunction });
    hashes.hashOf(surfaceKey("Svc"));
    expect(hashes.takeSnapshots()).toEqual([]);
  });
});

describe("DirectoryMembershipIndex#linesOf", () => {
  it("returns the sorted membership lines hashOf hashes", () => {
    const index = new DirectoryMembershipIndex({
      filePaths: [FILE, "src/sub/x.ts"],
      symbols: ROWS,
      isDocFile: () => false,
    });
    const lines = index.linesOf("src");
    expect(lines).toEqual(["d\u0000sub", "e\u0000svc.ts\u0000Svc", "f\u0000svc.ts"]);
    expect(index.hashOf("src")).toBe(fileContentHash((lines ?? []).join("\n")));
  });

  it("is undefined for an unknown directory", () => {
    expect(
      new DirectoryMembershipIndex({ filePaths: [FILE], symbols: [], isDocFile: () => false }).linesOf("lib"),
    ).toBe(undefined);
  });
});
