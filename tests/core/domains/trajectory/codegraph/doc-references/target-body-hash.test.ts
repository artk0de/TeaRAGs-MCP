/**
 * Doc drift target hashes (bd tea-rags-mcp-ltqx3, spec decision 3).
 *
 * Invariants under test:
 *   - a symbol hashes its trimmed body over its 1-based inclusive line range;
 *     a pure line shift keeps the hash, a body edit moves it;
 *   - a file hashes to the run's content hash, without rereading the file;
 *   - only files whose content moved are recomputed; a gone file or symbol
 *     loses its key; a key new to the table is hashed on demand with its
 *     file's baseline; nothing moved → nothing written.
 */
import { describe, expect, it } from "vitest";

import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import {
  DocTargetHashes,
  isDocDriftFileTarget,
  symbolBodyHash,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-body-hash.js";
import { encodeDocTargetKey } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-key.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const def = (symbolId: string, relPath: string, startLine?: number, endLine?: number): SymbolDefinition => ({
  symbolId,
  fqName: symbolId,
  shortName: symbolId,
  relPath,
  scope: [],
  ...(startLine === undefined ? {} : { startLine }),
  ...(endLine === undefined ? {} : { endLine }),
});
const symbolKey = (relPath: string, symbolId: string): string =>
  encodeDocTargetKey({ kind: "symbol", relPath, symbolId });
const fileKey = (relPath: string): string => encodeDocTargetKey({ kind: "file", relPath });

describe("symbolBodyHash", () => {
  const text = ["// header", "function a() {", "  return 1;", "}", ""].join("\n");

  it("reads the 1-based inclusive range, trimmed", () => {
    expect(symbolBodyHash(text, [{ startLine: 2, endLine: 4 }])).toBe(
      fileContentHash("function a() {\n  return 1;\n}"),
    );
  });

  it("keeps the hash on a pure line shift and moves it on a body edit", () => {
    const shifted = `// one more\n// and another\n${text}`;
    expect(symbolBodyHash(shifted, [{ startLine: 4, endLine: 6 }])).toBe(
      symbolBodyHash(text, [{ startLine: 2, endLine: 4 }]),
    );
    const edited = text.replace("return 1", "return 2");
    expect(symbolBodyHash(edited, [{ startLine: 2, endLine: 4 }])).not.toBe(
      symbolBodyHash(text, [{ startLine: 2, endLine: 4 }]),
    );
  });

  it("hashes several definitions in line order, whatever order they come in", () => {
    const two = "a\nb\nc\nd";
    expect(
      symbolBodyHash(two, [
        { startLine: 3, endLine: 4 },
        { startLine: 1, endLine: 1 },
      ]),
    ).toBe(
      symbolBodyHash(two, [
        { startLine: 1, endLine: 1 },
        { startLine: 3, endLine: 4 },
      ]),
    );
  });
});

describe("isDocDriftFileTarget", () => {
  it("takes a resolved non-doc file and refuses doc files and directories", () => {
    const files = new Set(["src/a.ts", "docs/b.md", "docs/c.mdx"]);
    const isFile = (p: string): boolean => files.has(p);
    expect(isDocDriftFileTarget("src/a.ts", isFile)).toBe(true);
    expect(isDocDriftFileTarget("docs/b.md", isFile)).toBe(false);
    expect(isDocDriftFileTarget("docs/c.mdx", isFile)).toBe(false);
    expect(isDocDriftFileTarget("src", isFile)).toBe(false);
  });
});

describe("DocTargetHashes", () => {
  const A1 = ["export class A {", "  run() {", "    return 1;", "  }", "}"].join("\n");

  function setup(opts: {
    stored?: Map<string, string>;
    texts?: Record<string, string>;
    hashes?: Record<string, string>;
  }) {
    const texts = opts.texts ?? { "src/a.ts": A1 };
    const reads: string[] = [];
    const table = new DocTargetHashes({
      stored: opts.stored ?? new Map(),
      symbols: [def("A", "src/a.ts", 1, 5), def("A#run", "src/a.ts", 2, 4), def("Loose", "src/b.ts")],
      fileContentHashes: new Map(Object.entries(opts.hashes ?? { "src/a.ts": "a1", "src/b.ts": "b1" })),
      fileContentHashesComplete: true,
      readFile: (relPath) => {
        reads.push(relPath);
        return texts[relPath];
      },
    });
    return { table, reads };
  }

  it("hashes a newly cited symbol and records its file's baseline", () => {
    const { table } = setup({});
    const hash = table.hashOf(symbolKey("src/a.ts", "A#run"));
    expect(hash).toBe(symbolBodyHash(A1, [{ startLine: 2, endLine: 4 }]));
    expect(table.takeWrite()).toEqual({
      rows: [
        { targetKey: symbolKey("src/a.ts", "A#run"), targetHash: hash },
        { targetKey: fileKey("src/a.ts"), targetHash: "a1" },
      ],
      removedKeys: [],
    });
  });

  it("hashes a file target to the run's content hash without reading it", () => {
    const { table, reads } = setup({});
    expect(table.hashOf(fileKey("src/b.ts"))).toBe("b1");
    expect(reads).toEqual([]);
  });

  it("falls back to the file hash for a definition without a line range", () => {
    const { table } = setup({});
    expect(table.hashOf(symbolKey("src/b.ts", "Loose"))).toBe("b1");
  });

  it("has no hash for an undefined symbol, a gone file or an undecodable key", () => {
    const { table } = setup({});
    expect(table.hashOf(symbolKey("src/a.ts", "Nope"))).toBeUndefined();
    expect(table.hashOf(fileKey("src/gone.ts"))).toBeUndefined();
    expect(table.hashOf("garbage")).toBeUndefined();
    expect(table.takeWrite()).toEqual({ rows: [], removedKeys: [] });
  });

  it("a completion with no moved file and no new target writes nothing and reads nothing", () => {
    const runKey = symbolKey("src/a.ts", "A#run");
    const stored = new Map([
      [runKey, symbolBodyHash(A1, [{ startLine: 2, endLine: 4 }])],
      [fileKey("src/a.ts"), "a1"],
    ]);
    const { table, reads } = setup({ stored });
    table.refreshChangedFiles();
    expect(table.hashOf(runKey)).toBe(stored.get(runKey));
    expect(table.takeWrite()).toEqual({ rows: [], removedKeys: [] });
    expect(reads).toEqual([]);
  });

  it("recomputes a moved file's keys: a line shift keeps the body hash, the baseline moves", () => {
    const runKey = symbolKey("src/a.ts", "A#run");
    const stored = new Map([
      [runKey, symbolBodyHash(A1, [{ startLine: 2, endLine: 4 }])],
      [fileKey("src/a.ts"), "a1"],
    ]);
    const shifted = `// new line\n${A1}`;
    // The walker moved the definition one line down with the text.
    const moved = new DocTargetHashes({
      stored,
      symbols: [def("A#run", "src/a.ts", 3, 5)],
      fileContentHashes: new Map([["src/a.ts", "a2"]]),
      fileContentHashesComplete: true,
      readFile: () => shifted,
    });
    moved.refreshChangedFiles();
    expect(moved.takeWrite()).toEqual({
      rows: [{ targetKey: fileKey("src/a.ts"), targetHash: "a2" }],
      removedKeys: [],
    });
  });

  it("a body edit moves the symbol's hash; a removed definition loses its key", () => {
    const runKey = symbolKey("src/a.ts", "A#run");
    const goneKey = symbolKey("src/a.ts", "A#gone");
    const stored = new Map([
      [runKey, symbolBodyHash(A1, [{ startLine: 2, endLine: 4 }])],
      [goneKey, "old"],
      [fileKey("src/a.ts"), "a1"],
    ]);
    const edited = A1.replace("return 1", "return 2");
    const { table } = setup({ stored, texts: { "src/a.ts": edited }, hashes: { "src/a.ts": "a2", "src/b.ts": "b1" } });
    table.refreshChangedFiles();
    const write = table.takeWrite();
    expect(write.removedKeys).toEqual([goneKey]);
    expect(new Map(write.rows.map((r) => [r.targetKey, r.targetHash]))).toEqual(
      new Map([
        [runKey, symbolBodyHash(edited, [{ startLine: 2, endLine: 4 }])],
        [fileKey("src/a.ts"), "a2"],
      ]),
    );
    expect(table.hashOf(goneKey)).toBeUndefined();
  });

  it("a file the complete map no longer names loses every key", () => {
    const stored = new Map([
      [symbolKey("src/a.ts", "A"), "h"],
      [fileKey("src/a.ts"), "a1"],
    ]);
    const { table } = setup({ stored, hashes: { "src/b.ts": "b1" } });
    table.refreshChangedFiles();
    expect(table.takeWrite()).toEqual({ rows: [], removedKeys: [symbolKey("src/a.ts", "A"), fileKey("src/a.ts")] });
  });

  it("an unreadable moved file is left as stored, baseline included, so the next completion retries", () => {
    const stored = new Map([
      [symbolKey("src/a.ts", "A"), "h"],
      [fileKey("src/a.ts"), "a1"],
    ]);
    const { table } = setup({ stored, texts: {}, hashes: { "src/a.ts": "a2" } });
    table.refreshChangedFiles();
    expect(table.takeWrite()).toEqual({ rows: [], removedKeys: [] });
  });

  it("takeWrite drains: a second take returns only later writes", () => {
    const { table } = setup({});
    table.hashOf(fileKey("src/b.ts"));
    expect(table.takeWrite().rows).toHaveLength(1);
    expect(table.takeWrite()).toEqual({ rows: [], removedKeys: [] });
  });
});
