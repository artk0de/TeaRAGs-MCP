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

describe("doc drift surface and lines target keys (bd tea-rags-mcp-bwilt.2)", () => {
  it("round-trips a surface target in the documented format", () => {
    const surface = { kind: "surface", relPath: "src/a.ts", symbolId: "Billing::Charge" } as const;
    expect(encodeDocTargetKey(surface)).toBe("surface\u0000src/a.ts\u0000Billing::Charge");
    expect(decodeDocTargetKey(encodeDocTargetKey(surface))).toEqual(surface);
  });

  it("round-trips a lines target in the documented format", () => {
    const lines = { kind: "lines", relPath: "src/a.ts", startLine: 40, endLine: 58 } as const;
    expect(encodeDocTargetKey(lines)).toBe("lines\u0000src/a.ts\u000040-58");
    expect(decodeDocTargetKey(encodeDocTargetKey(lines))).toEqual(lines);
  });

  it("normalises a single-line anchor (L40) to 40-40", () => {
    const single = { kind: "lines", relPath: "src/a.ts", startLine: 40, endLine: 40 } as const;
    expect(encodeDocTargetKey(single)).toBe("lines\u0000src/a.ts\u000040-40");
    expect(decodeDocTargetKey("lines\u0000src/a.ts\u000040-40")).toEqual(single);
  });

  it("rejects encoding a lines range below 1, inverted or fractional", () => {
    const at = (startLine: number, endLine: number) =>
      ({ kind: "lines", relPath: "src/a.ts", startLine, endLine }) as const;
    expect(() => encodeDocTargetKey(at(0, 3))).toThrow(/lines target key/u);
    expect(() => encodeDocTargetKey(at(5, 2))).toThrow(/lines target key/u);
    expect(() => encodeDocTargetKey(at(1.5, 2))).toThrow(/lines target key/u);
  });

  it("decodes a malformed lines key to null", () => {
    for (const range of ["0-3", "5-2", "a-b", "40", "-3", "1-2-3"]) {
      const key = `lines\u0000src/a.ts\u0000${range}`;
      expect(decodeDocTargetKey(key), JSON.stringify(key)).toBeNull();
    }
    expect(decodeDocTargetKey("lines\u0000\u00001-2")).toBeNull();
    expect(decodeDocTargetKey("lines\u0000src/a.ts")).toBeNull();
  });

  it("decodes a malformed surface key to null", () => {
    for (const key of ["surface\u0000src/a.ts", "surface\u0000\u0000Billing::Charge", "surface\u0000src/a.ts\u0000"]) {
      expect(decodeDocTargetKey(key), JSON.stringify(key)).toBeNull();
    }
  });

  it("leaves the existing kinds' keys unchanged", () => {
    expect(encodeDocTargetKey({ kind: "symbol", relPath: "src/a.ts", symbolId: "X" })).toBe(
      "symbol\u0000src/a.ts\u0000X",
    );
    expect(encodeDocTargetKey({ kind: "file", relPath: "src/a.ts" })).toBe("file\u0000src/a.ts");
    expect(encodeDocTargetKey({ kind: "directory", relPath: "src" })).toBe("directory\u0000src");
  });
});
