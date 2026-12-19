/**
 * Doc drift target keys (bd tea-rags-mcp-ltqx3): a stable, decodable codec.
 */
import { describe, expect, it } from "vitest";

import {
  decodeDocTargetKey,
  encodeDocTargetKey,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-key.js";

describe("doc drift target keys", () => {
  it("round-trips a symbol target with its file and a file target", () => {
    const symbol = { kind: "symbol", relPath: "src/a.ts", symbolId: "Billing::Charge#perform" } as const;
    const file = { kind: "file", relPath: "src/a.ts" } as const;
    expect(decodeDocTargetKey(encodeDocTargetKey(symbol))).toEqual(symbol);
    expect(decodeDocTargetKey(encodeDocTargetKey(file))).toEqual(file);
  });

  it("keeps the documented NUL-separated format", () => {
    expect(encodeDocTargetKey({ kind: "symbol", relPath: "src/a.ts", symbolId: "A.b" })).toBe(
      "symbol\u0000src/a.ts\u0000A.b",
    );
    expect(encodeDocTargetKey({ kind: "file", relPath: "src/a.ts" })).toBe("file\u0000src/a.ts");
  });

  it("separates the same symbol id defined in two files", () => {
    expect(encodeDocTargetKey({ kind: "symbol", relPath: "a.ts", symbolId: "X" })).not.toBe(
      encodeDocTargetKey({ kind: "symbol", relPath: "b.ts", symbolId: "X" }),
    );
  });

  it("decodes a key it did not write to null", () => {
    for (const key of ["", "file", "file\u0000", "symbol\u0000a.ts", "dir\u0000src", "symbol\u0000a.ts\u0000"]) {
      expect(decodeDocTargetKey(key), JSON.stringify(key)).toBeNull();
    }
  });
});

describe("doc drift directory target keys (bd tea-rags-mcp-bwilt)", () => {
  it("round-trips a directory target in the documented format", () => {
    const directory = { kind: "directory", relPath: "src/core/domains" } as const;
    expect(encodeDocTargetKey(directory)).toBe("directory\u0000src/core/domains");
    expect(decodeDocTargetKey(encodeDocTargetKey(directory))).toEqual(directory);
  });

  it("rejects encoding an empty directory path", () => {
    expect(() => encodeDocTargetKey({ kind: "directory", relPath: "" })).toThrow(/empty/u);
  });

  it("rejects encoding a directory path with a trailing slash", () => {
    expect(() => encodeDocTargetKey({ kind: "directory", relPath: "src/core/" })).toThrow(/trailing slash/u);
  });

  it("decodes a malformed directory key to null", () => {
    for (const key of ["directory\u0000", "directory", "directory\u0000src\u0000x"]) {
      expect(decodeDocTargetKey(key), JSON.stringify(key)).toBeNull();
    }
  });
});
