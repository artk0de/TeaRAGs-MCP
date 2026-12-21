/**
 * The GGUF header reader across every integer width a context length can be
 * stored in, the malformed shapes it must refuse rather than misread (nested
 * arrays, unknown value types), and the `isGgufFile` magic probe.
 * gguf-metadata.test.ts pins the u32/u64 and truncation paths.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  isGgufFile,
  readGgufContextLength,
} from "../../../../../src/core/adapters/embeddings/llama-server/gguf-metadata.js";

const UINT8 = 0;
const UINT16 = 2;
const UINT32 = 4;
const INT32 = 5;
const FLOAT32 = 6;
const STRING = 8;
const ARRAY = 9;
const INT64 = 11;

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

function u64(n: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

function str(s: string): Buffer {
  const bytes = Buffer.from(s, "utf8");
  return Buffer.concat([u64(bytes.length), bytes]);
}

/** One KV pair: key, value type id, raw value bytes. */
function kv(key: string, type: number, value: Buffer): Buffer {
  return Buffer.concat([str(key), u32(type), value]);
}

function header(pairs: Buffer[]): Buffer {
  return Buffer.concat([Buffer.from("GGUF", "ascii"), u32(3), u64(0), u64(pairs.length), ...pairs]);
}

const ARCH = kv("general.architecture", STRING, str("bert"));

describe("readGgufContextLength — value types", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gguf-types-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function file(name: string, bytes: Buffer): string {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    return path;
  }

  it.each([
    ["uint8", UINT8, Buffer.from([200]), 200],
    [
      "uint16",
      UINT16,
      (() => {
        const b = Buffer.alloc(2);
        b.writeUInt16LE(4096);
        return b;
      })(),
      4096,
    ],
    [
      "int32",
      INT32,
      (() => {
        const b = Buffer.alloc(4);
        b.writeInt32LE(8192);
        return b;
      })(),
      8192,
    ],
    [
      "int64",
      INT64,
      (() => {
        const b = Buffer.alloc(8);
        b.writeBigInt64LE(32768n);
        return b;
      })(),
      32768,
    ],
  ])("reads a context length stored as %s", async (_name, type, bytes, expected) => {
    const path = file("m.gguf", header([ARCH, kv("bert.context_length", type, bytes)]));
    expect(await readGgufContextLength(path)).toBe(expected);
  });

  it("skips a fixed-width numeric array and a float value before the context length", async () => {
    const floats = Buffer.concat([u32(FLOAT32), u64(3), Buffer.alloc(12)]);
    const path = file(
      "m.gguf",
      header([
        kv("tokenizer.scores", ARRAY, floats),
        kv("bert.rope_scale", FLOAT32, Buffer.alloc(4)),
        ARCH,
        kv("bert.context_length", UINT32, u32(2048)),
      ]),
    );
    expect(await readGgufContextLength(path)).toBe(2048);
  });

  it("ignores a context length whose value is a string, not a number", async () => {
    const path = file("m.gguf", header([ARCH, kv("bert.context_length", STRING, str("2048"))]));
    expect(await readGgufContextLength(path)).toBeUndefined();
  });

  it("refuses an array of arrays rather than guessing its size", async () => {
    const nested = Buffer.concat([u32(ARRAY), u64(1)]);
    const path = file(
      "m.gguf",
      header([kv("weird.nested", ARRAY, nested), ARCH, kv("bert.context_length", UINT32, u32(512))]),
    );
    expect(await readGgufContextLength(path)).toBeUndefined();
  });

  it("refuses a value of an unknown type id", async () => {
    const path = file(
      "m.gguf",
      header([kv("weird.unknown", 42, Buffer.alloc(8)), ARCH, kv("bert.context_length", UINT32, u32(512))]),
    );
    expect(await readGgufContextLength(path)).toBeUndefined();
  });

  it("refuses a length past the safe-integer range", async () => {
    const huge = Buffer.concat([u64(2n ** 60n)]);
    const path = file("m.gguf", Buffer.concat([Buffer.from("GGUF", "ascii"), u32(3), u64(0), huge]));
    expect(await readGgufContextLength(path)).toBeUndefined();
  });

  it("answers undefined for a directory", async () => {
    const sub = join(dir, "sub.gguf");
    mkdirSync(sub);
    expect(await readGgufContextLength(sub)).toBeUndefined();
  });
});

describe("isGgufFile", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gguf-magic-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is true for a file opening with the GGUF magic and false for other bytes, short files, directories and missing paths", async () => {
    const gguf = join(dir, "a.gguf");
    writeFileSync(gguf, header([ARCH]));
    const text = join(dir, "b.gguf");
    writeFileSync(text, "not a model");
    const short = join(dir, "c.gguf");
    writeFileSync(short, "GG");
    const sub = join(dir, "d.gguf");
    mkdirSync(sub);

    expect(await isGgufFile(gguf)).toBe(true);
    expect(await isGgufFile(text)).toBe(false);
    expect(await isGgufFile(short)).toBe(false);
    expect(await isGgufFile(sub)).toBe(false);
    expect(await isGgufFile(join(dir, "missing.gguf"))).toBe(false);
  });
});
