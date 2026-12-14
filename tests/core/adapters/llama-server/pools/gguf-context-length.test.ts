import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  readGgufContextLength,
  readGgufContextLengthFromFile,
} from "../../../../../src/core/adapters/llama-server/pools/gguf-context-length.js";

// GGUF value type ids.
const UINT8 = 0;
const UINT32 = 4;
const FLOAT32 = 6;
const BOOL = 7;
const STRING = 8;
const ARRAY = 9;
const UINT64 = 10;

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

function ggufString(s: string): Buffer {
  const bytes = Buffer.from(s, "utf8");
  return Buffer.concat([u64(bytes.length), bytes]);
}

function kv(key: string, type: number, value: Buffer): Buffer {
  return Buffer.concat([ggufString(key), u32(type), value]);
}

function header(kvs: Buffer[], o: { magic?: string; version?: number } = {}): Buffer {
  return Buffer.concat([Buffer.from(o.magic ?? "GGUF", "ascii"), u32(o.version ?? 3), u64(0), u64(kvs.length), ...kvs]);
}

const ARCH = kv("general.architecture", STRING, ggufString("jina-bert-v2"));
const CONTEXT = kv("jina-bert-v2.context_length", UINT32, u32(8192));

describe("readGgufContextLength", () => {
  it("reads <general.architecture>.context_length from a v3 header", () => {
    expect(readGgufContextLength(header([ARCH, CONTEXT]))).toBe(8192);
  });

  it("reads a v2 header and skips values of every other type before the key", () => {
    const floats = Buffer.concat([u32(FLOAT32), u64(2), Buffer.alloc(8)]);
    const strings = Buffer.concat([u32(STRING), u64(2), ggufString("a"), ggufString("bc")]);
    const bytes = header(
      [
        kv("general.flag", BOOL, Buffer.from([1])),
        kv("general.u8", UINT8, Buffer.from([7])),
        ARCH,
        kv("tokenizer.scores", ARRAY, floats),
        kv("tokenizer.tokens", ARRAY, strings),
        kv("other-arch.context_length", UINT32, u32(512)),
        kv("jina-bert-v2.context_length", UINT64, u64(4096)),
      ],
      { version: 2 },
    );

    expect(readGgufContextLength(bytes)).toBe(4096);
  });

  it("returns null when the architecture's context_length key is missing", () => {
    expect(readGgufContextLength(header([ARCH, kv("other-arch.context_length", UINT32, u32(512))]))).toBeNull();
  });

  it("returns null without a general.architecture key", () => {
    expect(readGgufContextLength(header([CONTEXT]))).toBeNull();
  });

  it("returns null on a wrong magic", () => {
    expect(readGgufContextLength(header([ARCH, CONTEXT], { magic: "GGML" }))).toBeNull();
  });

  it("returns null on a v1 header", () => {
    expect(readGgufContextLength(header([ARCH, CONTEXT], { version: 1 }))).toBeNull();
  });

  it("returns null on a truncated buffer", () => {
    const full = header([ARCH, CONTEXT]);

    expect(readGgufContextLength(full.subarray(0, full.length - 2))).toBeNull();
    expect(readGgufContextLength(full.subarray(0, 10))).toBeNull();
  });
});

describe("readGgufContextLengthFromFile", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gguf-ctx-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads the context length from a GGUF file followed by tensor data", async () => {
    const path = join(dir, "m.gguf");
    writeFileSync(path, Buffer.concat([header([ARCH, CONTEXT]), Buffer.alloc(1024)]));

    expect(await readGgufContextLengthFromFile(path)).toBe(8192);
  });

  it("returns null for a missing file", async () => {
    expect(await readGgufContextLengthFromFile(join(dir, "absent.gguf"))).toBeNull();
  });

  it("returns null when the key lies past the 4 MiB read window", async () => {
    const path = join(dir, "big.gguf");
    const filler = kv("general.filler", STRING, ggufString("x".repeat(4 * 1024 * 1024)));
    writeFileSync(path, header([ARCH, filler, CONTEXT]));

    expect(await readGgufContextLengthFromFile(path)).toBeNull();
  });
});
