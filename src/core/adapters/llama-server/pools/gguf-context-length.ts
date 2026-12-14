// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * The context window a provisioned GGUF was trained for —
 * `<general.architecture>.context_length` — parsed synchronously from bytes
 * already in memory, so a pool can size `-c` before it spawns. GGUF v2 and v3
 * (64-bit counts and lengths, little-endian); v1, a wrong magic, a truncated
 * buffer or a missing key answer `null`.
 */

import { open } from "node:fs/promises";

const GGUF_MAGIC = [0x47, 0x47, 0x55, 0x46]; // "GGUF"
/** The architecture keys precede the tokenizer vocabulary; a header that buries them past this is not read. */
const MAX_FILE_READ_BYTES = 4 * 1024 * 1024;

const TYPE_UINT8 = 0;
const TYPE_INT8 = 1;
const TYPE_UINT16 = 2;
const TYPE_INT16 = 3;
const TYPE_UINT32 = 4;
const TYPE_INT32 = 5;
const TYPE_STRING = 8;
const TYPE_ARRAY = 9;
const TYPE_UINT64 = 10;
const TYPE_INT64 = 11;
/** Byte width of each fixed-size GGUF value type, by type id (float32 = 6, bool = 7, float64 = 12). */
const FIXED_WIDTH: Readonly<Record<number, number>> = {
  [TYPE_UINT8]: 1,
  [TYPE_INT8]: 1,
  [TYPE_UINT16]: 2,
  [TYPE_INT16]: 2,
  [TYPE_UINT32]: 4,
  [TYPE_INT32]: 4,
  6: 4,
  7: 1,
  [TYPE_UINT64]: 8,
  [TYPE_INT64]: 8,
  12: 8,
};

/** Signals a header that ends, or claims a size, past the buffer; the parse answers `null`. */
class GgufHeaderUnreadableError extends Error {}

/** Sequential little-endian reader over one in-memory buffer. */
class GgufByteReader {
  private readonly view: DataView;
  private pos = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** Advance past `length` bytes and return the offset they start at. */
  take(length: number): number {
    const start = this.pos;
    if (length < 0 || start + length > this.bytes.byteLength) throw new GgufHeaderUnreadableError();
    this.pos = start + length;
    return start;
  }

  u8(): number {
    return this.view.getUint8(this.take(1));
  }

  u32(): number {
    return this.view.getUint32(this.take(4), true);
  }

  /** A fixed-size value of `type`: integers decoded, floats and bools skipped as `undefined`. */
  integer(type: number): number | undefined {
    const start = this.take(widthOf(type));
    switch (type) {
      case TYPE_UINT8:
        return this.view.getUint8(start);
      case TYPE_INT8:
        return this.view.getInt8(start);
      case TYPE_UINT16:
        return this.view.getUint16(start, true);
      case TYPE_INT16:
        return this.view.getInt16(start, true);
      case TYPE_UINT32:
        return this.view.getUint32(start, true);
      case TYPE_INT32:
        return this.view.getInt32(start, true);
      case TYPE_UINT64:
        return Number(this.view.getBigUint64(start, true));
      case TYPE_INT64:
        return Number(this.view.getBigInt64(start, true));
      default:
        return undefined;
    }
  }

  u64(): number {
    const value = this.view.getBigUint64(this.take(8), true);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new GgufHeaderUnreadableError();
    return Number(value);
  }

  string(): string {
    const length = this.u64();
    const start = this.take(length);
    return new TextDecoder().decode(this.bytes.subarray(start, start + length));
  }
}

function widthOf(type: number): number {
  const width = FIXED_WIDTH[type];
  if (width === undefined) throw new GgufHeaderUnreadableError();
  return width;
}

/** An integer or string value; floats, bools and arrays are skipped and answer `undefined`. */
function readValue(reader: GgufByteReader, type: number): number | string | undefined {
  if (type === TYPE_STRING) return reader.string();
  if (type === TYPE_ARRAY) {
    const itemType = reader.u32();
    const count = reader.u64();
    if (itemType === TYPE_STRING) {
      for (let i = 0; i < count; i++) reader.take(reader.u64());
    } else if (itemType === TYPE_ARRAY) {
      throw new GgufHeaderUnreadableError();
    } else {
      reader.take(count * widthOf(itemType));
    }
    return undefined;
  }
  return reader.integer(type);
}

function scanContextLength(reader: GgufByteReader): number | null {
  if (GGUF_MAGIC.some((byte) => reader.u8() !== byte)) return null;
  if (reader.u32() < 2) return null;
  reader.u64(); // tensor count — the tensor infos are never read
  const kvCount = reader.u64();

  let architecture: string | undefined;
  const contextLengths = new Map<string, number>();
  for (let i = 0; i < kvCount; i++) {
    const key = reader.string();
    const value = readValue(reader, reader.u32());
    if (key === "general.architecture" && typeof value === "string") architecture = value;
    else if (key.endsWith(".context_length") && typeof value === "number") contextLengths.set(key, value);
    if (architecture !== undefined && contextLengths.has(`${architecture}.context_length`)) break;
  }
  return architecture === undefined ? null : (contextLengths.get(`${architecture}.context_length`) ?? null);
}

/** `<general.architecture>.context_length` from the GGUF v2/v3 metadata header in `bytes`; null when absent. */
export function readGgufContextLength(bytes: Uint8Array): number | null {
  try {
    return scanContextLength(new GgufByteReader(bytes));
  } catch (error) {
    if (error instanceof GgufHeaderUnreadableError) return null;
    throw error;
  }
}

/** {@link readGgufContextLength} over the first 4 MiB of the file at `path`; null when unreadable. */
export async function readGgufContextLengthFromFile(path: string): Promise<number | null> {
  let handle;
  try {
    handle = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const buffer = new Uint8Array(MAX_FILE_READ_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MAX_FILE_READ_BYTES, 0);
    return readGgufContextLength(buffer.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}
