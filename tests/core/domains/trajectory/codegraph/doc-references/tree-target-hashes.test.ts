/**
 * Doc drift target hashes as a working tree has them (bd tea-rags-mcp-31pvm).
 *
 * Invariants under test:
 *   - a target whose file the tree changed hashes from the tree's text and
 *     definitions, and equals what the next index computes for that text;
 *   - a target the tree delta does not touch is not answered (the index hash stands);
 *   - a target whose file the tree deleted, or a symbol it no longer defines, is gone;
 *   - a directory whose membership the delta moves hashes over the tree's file set.
 */
import { describe, expect, it } from "vitest";

import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import { DocTargetHashes } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-body-hash.js";
import { encodeDocTargetKey } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-key.js";
import { treeDocTargetHashes } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/tree-target-hashes.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const def = (symbolId: string, relPath: string, startLine: number, endLine: number): SymbolDefinition => ({
  symbolId,
  fqName: symbolId,
  shortName: symbolId,
  relPath,
  scope: [],
  symbolKind: "class",
  startLine,
  endLine,
});
const symbolKey = (relPath: string, symbolId: string): string =>
  encodeDocTargetKey({ kind: "symbol", relPath, symbolId });
const fileKey = (relPath: string): string => encodeDocTargetKey({ kind: "file", relPath });
const dirKey = (relPath: string): string => encodeDocTargetKey({ kind: "directory", relPath });

const FOO = "src/foo.ts";
const OLD = ["export class Foo {", "  bar() { return 1; }", "}", ""].join("\n");
const NEW = ["// moved down", "export class Foo {", "  bar() { return 2; }", "}", ""].join("\n");
const OLD_DEFS = [def("Foo", FOO, 1, 3)];
const NEW_DEFS = [def("Foo", FOO, 2, 4)];

/** The hashes an index computes: the stored table of the old text, refreshed by a run over `files`. */
function indexHashes(
  keys: readonly string[],
  before: { files: Record<string, string>; symbols: SymbolDefinition[] },
  after: { files: Record<string, string>; symbols: SymbolDefinition[] },
): Map<string, string | undefined> {
  const hashesOf = (state: { files: Record<string, string> }) =>
    new Map(Object.entries(state.files).map(([relPath, text]) => [relPath, fileContentHash(text)]));
  const first = new DocTargetHashes({
    stored: new Map(),
    symbols: before.symbols,
    fileContentHashes: hashesOf(before),
    fileContentHashesComplete: true,
    readFile: (relPath) => before.files[relPath],
  });
  for (const key of keys) first.hashOf(key);
  const stored = new Map(first.takeWrite().rows.map((row) => [row.targetKey, row.targetHash]));
  const next = new DocTargetHashes({
    stored,
    symbols: after.symbols,
    fileContentHashes: hashesOf(after),
    fileContentHashesComplete: true,
    readFile: (relPath) => after.files[relPath],
  });
  next.refreshChangedFiles();
  next.refreshDirectories();
  return new Map(keys.map((key) => [key, next.hashOf(key)]));
}

describe("treeDocTargetHashes (bd tea-rags-mcp-31pvm)", () => {
  it("hashes an edited symbol from the tree text, equal to what the next index computes", () => {
    const key = symbolKey(FOO, "Foo");
    const tree = treeDocTargetHashes({
      targetKeys: [key],
      indexSymbols: OLD_DEFS,
      indexFilePaths: [FOO],
      tree: { changed: new Map([[FOO, { text: NEW, symbols: NEW_DEFS }]]), deleted: new Set() },
    });
    const indexed = indexHashes(
      [key],
      { files: { [FOO]: OLD }, symbols: OLD_DEFS },
      { files: { [FOO]: NEW }, symbols: NEW_DEFS },
    );
    expect(tree.get(key)).toEqual({ kind: "hash", hash: indexed.get(key) });
    const before = indexHashes(
      [key],
      { files: { [FOO]: OLD }, symbols: OLD_DEFS },
      { files: { [FOO]: OLD }, symbols: OLD_DEFS },
    );
    expect(tree.get(key)).not.toEqual({ kind: "hash", hash: before.get(key) });
  });

  it("hashes an edited file target as the tree's content hash, equal to the next index's", () => {
    const key = fileKey(FOO);
    const tree = treeDocTargetHashes({
      targetKeys: [key],
      indexSymbols: OLD_DEFS,
      indexFilePaths: [FOO],
      tree: { changed: new Map([[FOO, { text: NEW, symbols: NEW_DEFS }]]), deleted: new Set() },
    });
    const indexed = indexHashes(
      [key],
      { files: { [FOO]: OLD }, symbols: OLD_DEFS },
      { files: { [FOO]: NEW }, symbols: NEW_DEFS },
    );
    expect(tree.get(key)).toEqual({ kind: "hash", hash: indexed.get(key) });
  });

  it("does not answer a target the tree delta leaves alone", () => {
    const tree = treeDocTargetHashes({
      targetKeys: [symbolKey("src/other.ts", "Other"), fileKey("src/other.ts")],
      indexSymbols: [...OLD_DEFS, def("Other", "src/other.ts", 1, 2)],
      indexFilePaths: [FOO, "src/other.ts"],
      tree: { changed: new Map([[FOO, { text: NEW, symbols: NEW_DEFS }]]), deleted: new Set() },
    });
    expect(tree.size).toBe(0);
  });

  it("calls a target gone when the tree deleted its file or no longer defines its symbol", () => {
    const tree = treeDocTargetHashes({
      targetKeys: [symbolKey(FOO, "Foo"), fileKey("src/x.ts"), symbolKey("src/x.ts", "X")],
      indexSymbols: [...OLD_DEFS, def("X", "src/x.ts", 1, 2)],
      indexFilePaths: [FOO, "src/x.ts"],
      tree: { changed: new Map([[FOO, { text: NEW, symbols: [] }]]), deleted: new Set(["src/x.ts"]) },
    });
    expect(tree.get(symbolKey(FOO, "Foo"))).toEqual({ kind: "gone" });
    expect(tree.get(fileKey("src/x.ts"))).toEqual({ kind: "gone" });
    expect(tree.get(symbolKey("src/x.ts", "X"))).toEqual({ kind: "gone" });
  });

  it("hashes a directory the delta adds a file to over the tree's membership, equal to the next index's", () => {
    const key = dirKey("src");
    const added = "src/bar.ts";
    const barText = "export class Bar {}\n";
    const barDefs = [def("Bar", added, 1, 1)];
    const tree = treeDocTargetHashes({
      targetKeys: [key, dirKey("lib")],
      indexSymbols: OLD_DEFS,
      indexFilePaths: [FOO, "lib/z.ts"],
      tree: { changed: new Map([[added, { text: barText, symbols: barDefs }]]), deleted: new Set() },
    });
    const indexed = indexHashes(
      [key],
      { files: { [FOO]: OLD, "lib/z.ts": "" }, symbols: OLD_DEFS },
      { files: { [FOO]: OLD, "lib/z.ts": "", [added]: barText }, symbols: [...OLD_DEFS, ...barDefs] },
    );
    expect(tree.get(key)).toEqual({ kind: "hash", hash: indexed.get(key) });
    expect(tree.has(dirKey("lib"))).toBe(false);
  });
});
